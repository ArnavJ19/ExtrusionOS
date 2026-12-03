import test from 'node:test';
import assert from 'node:assert/strict';
import { Linter } from 'eslint';
import { roundHalfUp } from '../lib/calculations/pcda/rounding.ts';
import { calculateExpenseAmounts,complementaryBlendPercent } from '../lib/calculations/expense-amounts.ts';
import { formatFixedDecimal } from '../lib/utils/fixed-decimal.ts';
import fsBoundaries from '../scripts/eslint/fs-boundaries.mjs';

test('FS-133 decimal half-ties and negative corrections use the NUMERIC contract',()=>{
  for(const [value,places,expected] of [[1.005,2,1.01],[-1.005,2,-1.01],[2.675,2,2.68],[0.0005,3,0.001],[-0.0005,3,-0.001],[1.23e-7,9,0.000000123]])assert.equal(roundHalfUp(value,places),expected);
  assert.equal(Object.is(roundHalfUp(-0.0001,2),-0),false);
  assert.equal(formatFixedDecimal(1.005,2),'1.01');assert.equal(formatFixedDecimal(NaN,2),'Unavailable');
  assert.throws(()=>roundHalfUp(1,-1),RangeError);assert.throws(()=>roundHalfUp(1,1.5),RangeError);
});
test('FS-133 expense arithmetic has an independently checked paise result and refuses invalid inputs',()=>{
  // 12.5 kg * INR 245.2 = 3065; +551.70 tax +100 freight -16.70 discount = 3700.
  assert.deepEqual(calculateExpenseAmounts({quantity:12.5,rate:245.2,baseAmount:0,totalAmount:0,tax:551.7,freight:100,discount:16.7}),{base:3065,total:3700});
  assert.deepEqual(calculateExpenseAmounts({quantity:1,rate:1.005,baseAmount:0,totalAmount:0,tax:0,freight:0,discount:0}),{base:1.01,total:1.01});
  assert.deepEqual(calculateExpenseAmounts({quantity:3,rate:1.005,baseAmount:0,totalAmount:0,tax:0.015,freight:0,discount:0.01}),{base:3.02,total:3.03});
  assert.deepEqual(calculateExpenseAmounts({quantity:1e-7,rate:50000,baseAmount:0,totalAmount:0,tax:0,freight:0,discount:0}),{base:0.01,total:0.01});
  for(const value of [NaN,Infinity,-1])assert.throws(()=>calculateExpenseAmounts({quantity:value,rate:2,baseAmount:0,totalAmount:0,tax:0,freight:0,discount:0}),/finite|nonnegative/i);
  assert.throws(()=>calculateExpenseAmounts({quantity:1,rate:2,baseAmount:0,totalAmount:0,tax:0,freight:0,discount:3}),/discount/i);
  assert.equal(complementaryBlendPercent('62.125'),37.875);assert.equal(complementaryBlendPercent('bad'),null);
});
test('FS-89 ESLint refuses new direct and aliased browser writes while permitting reads and Map deletion',()=>{
  const lint=new Linter();const config=[{plugins:{fs:fsBoundaries},settings:{fsBoundaryBaseline:false},rules:{'fs/no-client-table-writes':'error'}}];
  for(const statement of ["db.from('dies').insert({})","db.from('roles').update({})","db['from']('x')['upsert']({})","const query=db.from('dies'); query.delete()"]){
    assert.equal(lint.verify(`'use client'; ${statement}`,config).length,1,statement);
  }
  for(const statement of ["db.from('dies').select('id')","new Map().delete('x')","db.from('dies').update({})"]){
    const directive=statement.includes('update')?"'use server';":"'use client';";
    assert.equal(lint.verify(`${directive} ${statement}`,config).length,0,statement);
  }
});
