import {test} from 'node:test';
import assert from 'node:assert/strict';
import {allowed,scope} from '../src/routes/operations.js';
test('department restrictions and owner protection',()=>{
 assert.ok(allowed('support_manager','POST','/support/123/reply'));
 assert.ok(!allowed('support_manager','GET','/users'));
 assert.ok(!allowed('analyst','POST','/jobs'));
 assert.ok(!allowed('scraping_manager','PUT','/sources/id/credentials'));
 assert.ok(!allowed('content_manager','GET','/content/../users'));
 assert.ok(!allowed('unknown','GET','/billing'));
 assert.ok(allowed('super_admin','GET','/billing'));
 process.env.MV_ADMIN_ROLES='{"someone":"super_admin"}';assert.equal(scope('someone'),'analyst');
});