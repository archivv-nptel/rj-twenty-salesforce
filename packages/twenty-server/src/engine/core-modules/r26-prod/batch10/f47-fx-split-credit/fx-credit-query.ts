import { buildSchema } from 'graphql';
export const fxCreditSchema =
  buildSchema(`type Query { fxCredit(id:ID!): FxCredit }
 type FxCredit {
   id:ID! version:Int! status:String! dealId:String!
   sourceCurrency:String! baseCurrency:String! amountSource:Float!
   fxRateDate:String! fxRateSource:String! lockedFxRate:Float!
   normalizedBaseCents:Float! roundingDiscrepancyCents:Float!
   attributionDigest:String! allocations:[FxAllocation!]!
 }
 type FxAllocation { repId:ID! role:String! creditPct:Float! allocatedBaseCents:Float! }`);
