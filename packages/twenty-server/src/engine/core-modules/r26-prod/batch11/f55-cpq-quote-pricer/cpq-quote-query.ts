import { buildSchema } from 'graphql';
export const cpqQuoteSchema =
  buildSchema(`type Query { cpqQuote(id:ID!): CpqQuote }
 type CpqQuote {
   id:ID! version:Int! status:String! opportunityId:ID!
   pricebookVersion:String! currency:String! manifest:CpqManifest!
   lineItems:[CpqItem!]!
 }
 type CpqItem { sku:String! productName:String! quantity:Int! termMonths:Int! discountPct:Float! }
 type CpqManifest {
   subtotalTcvCents:Float! totalDiscountCents:Float! netTcvCents:Float!
   netAcvCents:Float! requiresDealDeskApproval:Boolean! quoteDigestSha256:String!
   pricedLines:[CpqPrice!]!
 }
 type CpqPrice {sku:String! lineTcvCents:Float! lineAcvCents:Float! netMonthlyCents:Float!}`);
