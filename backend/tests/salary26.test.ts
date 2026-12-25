import assert from 'node:assert/strict';
import test from 'node:test';
import {indiaAnnualPay,payColumns} from '../src/services/ingestion/salary.js';
test('explicit annual pay from encoded employer HTML',()=>{
 const descriptionText='India Annual Pay Range &lt;span&gt;\u20b97,000,000&lt;/span&gt; &amp;mdash; \u20b910,000,000 INR';
 assert.deepEqual(payColumns({descriptionText,salaryText:null}),{salary_min:7000000,salary_max:10000000,salary_currency:'INR',salary_text:'\u20b970,00,000 \u2013 \u20b91,00,00,000 / year'});
});
test('reject loans, sales targets, mixed regions, ambiguous or malformed pay bands',()=>{
 for(const s of ['Loan offering \u20b950,000 to \u20b95 Lakh','closing contracts worth \u20b91 crore','US compensation range $120,000-$150,000','India Annual Pay Range INR 500 - INR 100','India Annual Pay Range INR 1,0 - INR 500','India Annual Pay Range INR 100 - INR 200 India Annual Pay Range INR 250 - INR 350'])assert.equal(indiaAnnualPay(s),null);
});