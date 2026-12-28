import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CORE_KNOWLEDGE_BASE,
  DEFAULT_SUPPORT_EMAIL,
  KNOWLEDGE_VERSION,
  retrieveKnowledge,
} from '../src/services/matchy/knowledgeBase.js';
import {
  buildFollowUps,
  containsSensitiveSecret,
  detectLanguage,
  extractOrdinalIndex,
  planTools,
} from '../src/services/matchy/orchestrator.js';
import {
  ALL_TOOL_NAMES,
  MATCHY_TOOLS,
  executeTool,
  formatSalaryForMatchy,
} from '../src/services/matchy/tools.js';

test('knowledge base is versioned, covers core modules, and retrieves relevant entries', () => {
  assert.ok(KNOWLEDGE_VERSION.length > 0);
  assert.ok(CORE_KNOWLEDGE_BASE.length >= 12);

  const salaryHits = retrieveKnowledge('how are USD salaries converted to INR?');
  assert.ok(salaryHits[0].topic.toLowerCase().includes('salary'));

  const otpHits = retrieveKnowledge('I am not receiving my login OTP email');
  assert.ok(otpHits[0].topic.toLowerCase().includes('login'));

  const supportHits = retrieveKnowledge('what is the official support email to report a fake job?');
  assert.ok(supportHits.some((h) => h.answer.includes(DEFAULT_SUPPORT_EMAIL)));

  const dbOverride = retrieveKnowledge('custom policy test', {
    dbNotes: [{ topic: 'Custom policy test', answer: 'Verified DB override answer.', enabled: true }],
  });
  assert.equal(dbOverride[0].source, 'db');
});

test('automatic language detection supports English, Hindi, Hinglish, and Marathi', () => {
  assert.equal(detectLanguage('Show frontend developer jobs'), 'English');
  assert.equal(detectLanguage('मुझे रिमोट नौकरियाँ दिखाओ'), 'Hindi');
  assert.equal(detectLanguage('Mujhe remote jobs dikhao'), 'Hinglish');
  assert.equal(detectLanguage('मला रिमोट नोकरी दाखव आणि माझा रेझ्युमे मॅच सांगा'), 'Marathi');
});

test('multi-turn conversation memory preserves filters and resolves ordinal references', () => {
  const turn1 = planTools('Show frontend jobs');
  assert.equal(turn1.topic, 'jobs');
  assert.equal(turn1.calls[0].name, 'search_jobs');
  assert.equal(turn1.calls[0].args.q, 'frontend');

  const turn2 = planTools('Only remote ones', turn1.nextContext, turn1.topic);
  assert.equal(turn2.calls[0].name, 'search_jobs');
  assert.equal(turn2.calls[0].args.q, 'frontend');
  assert.equal(turn2.calls[0].args.remote, true);

  const ctxWithCompanies = {
    ...turn2.nextContext,
    topic: 'matches' as const,
    lastCompanies: ['Stripe', 'Razorpay', 'Atlan'],
  };
  assert.equal(extractOrdinalIndex('What skills do I need for the second company?'), 1);
  const turn4 = planTools('What skills do I need for the second company?', ctxWithCompanies, 'matches');
  assert.equal(turn4.calls[0].name, 'get_my_matches');
  assert.equal(turn4.calls[0].args.company, 'Razorpay');
  assert.equal(turn4.calls[1].name, 'get_company_info');
  assert.equal(turn4.calls[1].args.companyName, 'Razorpay');

  const followUps = buildFollowUps('matches', ctxWithCompanies, []);
  assert.ok(followUps.length >= 2 && followUps.length <= 4);
  assert.ok(followUps.some((f) => /second company/i.test(f)));
});

test('security guardrails block secrets/PII and enforce tool registry permissions', async () => {
  assert.equal(containsSensitiveSecret('my password=supersecret'), true);
  assert.equal(containsSensitiveSecret('OTP 123456'), true);
  assert.equal(containsSensitiveSecret('gsk_1234567890abcdef'), true);
  assert.equal(containsSensitiveSecret('Show my frontend matches'), false);

  // Every tool must be read-only or draft-only by default
  for (const name of ALL_TOOL_NAMES) {
    assert.ok(['public_read', 'user_read', 'draft_only'].includes(MATCHY_TOOLS[name].permission));
  }

  const unknown = await executeTool('drop_all_tables', {}, { userId: '00000000-0000-0000-0000-000000000000' });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error, 'unknown_tool');

  const disabled = await executeTool('get_catalog_stats', {}, { userId: '00000000-0000-0000-0000-000000000000' }, []);
  assert.equal(disabled.ok, false);
  assert.equal(disabled.error, 'tool_disabled');

  const draft = await executeTool(
    'draft_support_ticket',
    { category: 'bug', subject: 'Jobs loading slow', description: 'Search timed out on Android.' },
    { userId: '00000000-0000-0000-0000-000000000000' },
  );
  assert.equal(draft.ok, true);
  assert.equal((draft.data.draft as { requiresConfirmation: boolean }).requiresConfirmation, true);
});

test('INR salary formatting preserves original foreign currency and marks approximate', () => {
  assert.equal(formatSalaryForMatchy('₹70,00,000 - ₹1,00,00,000 / year', null), '₹70,00,000 – ₹1,00,00,000 / year');
  assert.equal(
    formatSalaryForMatchy('$100K - $150K', { INR: 1, USD: 0.01 }),
    '≈ ₹1,00,00,000 – ₹1,50,00,000 ($100K - $150K)',
  );
  assert.equal(formatSalaryForMatchy('$100K - $150K', null), '$100K - $150K');
  assert.equal(formatSalaryForMatchy(null, { INR: 1, USD: 0.01 }), null);
});
