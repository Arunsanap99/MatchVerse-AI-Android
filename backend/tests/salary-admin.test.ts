import test from 'node:test';
import assert from 'node:assert/strict';
import {advertisedPay,atsSalary,payColumns} from '../src/services/ingestion/salary.js';

test('salary intervals and structured employer summaries',()=>{
 assert.equal(atsSalary({salaryRange:{min:300000,max:450000,currency:'INR',interval:'per-year'}}),'INR 3,00,000 - 4,50,000 / year');
 assert.equal(atsSalary({compensation:{scrapeableCompensationSalarySummary:'$207K - $285K'}}),'$207K - $285K');
 assert.equal(atsSalary({salaryRange:{min:30,max:24,currency:'USD'}}),null);
 assert.equal(atsSalary({salaryRange:{max:35,currency:'USD',interval:'per-hour'}}),'USD up to 35 / hour');
});
test('India salary and stipend extraction requires unambiguous advertised amounts',()=>{
 assert.equal(advertisedPay('CTC: 4.5 - 7 LPA'),'4.5 - 7 LPA');
 assert.equal(advertisedPay('<b>Stipend:</b> INR 20,000 per month'),'Stipend: INR 20,000 per month');
 assert.equal(advertisedPay('Salary: \u20b925,000/month'),'\u20b925,000/month');
 for(const s of ['Salary: competitive','Salary: 4000/month','Budget: 7 LPA','Stipend: INR 20 - 10 per day','Salary: 4 LPA or salary: 7 LPA'])assert.equal(advertisedPay(s),null);
 assert.equal(payColumns({salaryText:'INR 12 LPA',descriptionText:'CTC: 7 LPA'}).salary_text,'INR 12 LPA');
});
