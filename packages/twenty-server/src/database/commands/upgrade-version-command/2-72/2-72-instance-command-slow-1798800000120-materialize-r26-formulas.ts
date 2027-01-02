import {type DataSource,type QueryRunner} from 'typeorm';
import {RegisteredInstanceCommand} from 'src/engine/core-modules/upgrade/decorators/registered-instance-command.decorator';
import {type SlowInstanceCommand} from 'src/engine/core-modules/upgrade/interfaces/slow-instance-command.interface';

@RegisteredInstanceCommand('2.72.0',1798800000120,{type:'slow'})
export class MaterializeR26FormulasSlowInstanceCommand implements SlowInstanceCommand {
 async runDataMigration(dataSource:DataSource){
  await dataSource.transaction(async manager=>{
    if(!manager.queryRunner){throw new Error('Missing upgrade transaction');}
    await this.up(manager.queryRunner);
  });
  for(;;){
    const rows=await dataSource.query<{id:string}[]>(`
      WITH remaining AS (
        SELECT f.id FROM core.rj_twenty_salesforce_formula_dag_fields_f42 f
        WHERE jsonb_typeof(f.payload_json->'plan')='array'
          AND NOT EXISTS (SELECT 1 FROM core.r26_formula_outputs o
                          WHERE o.tenant_id=f.tenant_id AND o.formula_id=f.id AND o.revision=f.version)
        ORDER BY f.id LIMIT 100 FOR UPDATE
      ), applied AS (
        UPDATE core.rj_twenty_salesforce_formula_dag_fields_f42 f
        SET payload_json=f.payload_json FROM remaining WHERE remaining.id=f.id RETURNING f.id
      ) SELECT id FROM applied
    `);
    if(rows.length<100){return;}
  }
 }
 async up(runner:QueryRunner){
   const [state]=await runner.query("SELECT to_regclass('core.r26_formula_outputs') IS NOT NULL AS installed");
   if(state.installed){return;}
   // Interpret only the bounded postfix instruction set. No expression or identifier enters SQL text.
   await runner.query(`
   CREATE FUNCTION core.r26_compute_fields(plan jsonb,bindings jsonb) RETURNS jsonb
   LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog SET extra_float_digits=3 AS $body$
   DECLARE field jsonb; step jsonb; acc jsonb:='{}'; stack jsonb[]; depth integer;
           a jsonb; b jsonb; lhs float8; rhs float8; op text; val jsonb; key_name text;
   BEGIN
     IF jsonb_array_length(plan) NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'Invalid formula count'; END IF;
     FOR field IN SELECT value FROM jsonb_array_elements(plan) LOOP
       depth:=0; stack:=ARRAY[]::jsonb[]; key_name:=field->>'fieldName';
       IF bindings ? key_name OR acc ? key_name OR jsonb_array_length(field->'instructions')>2048 THEN
         RAISE EXCEPTION 'Invalid formula plan';
       END IF;
       FOR step IN SELECT value FROM jsonb_array_elements(field->'instructions') LOOP
         IF step ? 'literal' THEN val:=step->'literal';
         ELSIF step ? 'read' THEN val:=coalesce(acc->(step->>'read'),bindings->(step->>'read'));
         ELSE
           op:=step->>'operator'; b:=stack[depth]; depth:=depth-1;
           IF op='negate' THEN a:='0'; op:='-'; ELSE a:=stack[depth]; depth:=depth-1; END IF;
           IF depth<0 THEN RAISE EXCEPTION 'Malformed formula stack'; END IF;
           IF op='==' THEN val:=to_jsonb(a=b);
           ELSIF op='!=' THEN val:=to_jsonb(a<>b);
           ELSIF op='+' AND jsonb_typeof(a)='string' AND jsonb_typeof(b)='string' THEN
             val:=to_jsonb((a#>>'{}')||(b#>>'{}'));
           ELSE
             lhs:=a::float8; rhs:=b::float8;
             val:=CASE op WHEN '+' THEN to_jsonb(lhs+rhs) WHEN '-' THEN to_jsonb(lhs-rhs)
               WHEN '*' THEN to_jsonb(lhs*rhs) WHEN '/' THEN to_jsonb(lhs/rhs)
               WHEN '<' THEN to_jsonb(lhs<rhs) WHEN '<=' THEN to_jsonb(lhs<=rhs)
               WHEN '>' THEN to_jsonb(lhs>rhs) WHEN '>=' THEN to_jsonb(lhs>=rhs) END;
           END IF;
         END IF;
         IF val IS NULL OR (jsonb_typeof(val)='string' AND length(val#>>'{}')>4096)
            THEN RAISE EXCEPTION 'Invalid instruction or binding'; END IF;
         depth:=depth+1; stack[depth]:=val;
       END LOOP;
       IF depth<>1 OR jsonb_typeof(stack[1]) IS DISTINCT FROM
          (CASE field->>'returnType' WHEN 'TEXT' THEN 'string' WHEN 'BOOLEAN' THEN 'boolean'
           WHEN 'CURRENCY' THEN 'number' WHEN 'NUMBER' THEN 'number' END)
          THEN RAISE EXCEPTION 'Invalid formula result'; END IF;
       acc:=acc||jsonb_build_object(key_name,stack[1]);
     END LOOP;
     RETURN acc;
   END $body$;
   CREATE TABLE core.r26_formula_outputs(
     tenant_id varchar(128) NOT NULL,
     formula_id uuid NOT NULL REFERENCES core.rj_twenty_salesforce_formula_dag_fields_f42(id) ON DELETE CASCADE,
     revision integer NOT NULL, object_name text NOT NULL, source_id uuid, source_version integer,
     plan jsonb NOT NULL, bindings jsonb NOT NULL,
     computed jsonb GENERATED ALWAYS AS (core.r26_compute_fields(plan,bindings)) STORED,
     PRIMARY KEY(tenant_id,formula_id)
   );
   CREATE INDEX r26_formula_source ON core.r26_formula_outputs(tenant_id,object_name,source_id);
   ALTER TABLE core.r26_formula_outputs ENABLE ROW LEVEL SECURITY;
   ALTER TABLE core.r26_formula_outputs FORCE ROW LEVEL SECURITY;
   CREATE POLICY r26_formula_workspace ON core.r26_formula_outputs
     USING (tenant_id=current_setting('app.tenant_id',true))
     WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
   CREATE FUNCTION core.r26_project_formula() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $body$
   DECLARE payload jsonb:=NEW.payload_json; result jsonb;
   BEGIN
     DELETE FROM core.r26_formula_outputs WHERE tenant_id=NEW.tenant_id AND formula_id=NEW.id;
     IF jsonb_typeof(payload->'plan') IS DISTINCT FROM 'array' THEN RETURN NEW; END IF;
     INSERT INTO core.r26_formula_outputs(tenant_id,formula_id,revision,object_name,source_id,source_version,plan,bindings)
       VALUES(NEW.tenant_id,NEW.id,NEW.version,payload->>'objectApiName',(payload->>'sourceRecordId')::uuid,
          (payload->>'sourceVersion')::integer,payload->'plan',payload->'sampleBindings') RETURNING computed INTO result;
     IF result IS DISTINCT FROM payload->'values' THEN RAISE EXCEPTION 'Inconsistent formula result' USING ERRCODE='23514'; END IF;
     RETURN NEW;
   END $body$;
   CREATE TRIGGER r26_project_formula AFTER INSERT OR UPDATE OF payload_json,version ON core.rj_twenty_salesforce_formula_dag_fields_f42
     FOR EACH ROW EXECUTE FUNCTION core.r26_project_formula();
   `);
 }
 async down(runner:QueryRunner){
   await runner.query(`
     DROP TRIGGER r26_project_formula ON core.rj_twenty_salesforce_formula_dag_fields_f42;
     DROP FUNCTION core.r26_project_formula();
     DROP TABLE core.r26_formula_outputs;
     DROP FUNCTION core.r26_compute_fields(jsonb,jsonb);
   `);
 }
}
