import '../src/config/env.ts';
import { structured, providerStatus, interviewFormat } from '../src/services/matching/providers.ts';
import { z } from 'zod';
if (process.env.APPROVED_FREE_TEST !== 'yes') throw Error('Confirm free tier before running');
const prompt =
  'For a fresher SQL developer with a database project, generate exactly two interview questions per category Technical, HR, Resume, Project, Role. Keep each question and answer under 20 words. Use placeholders for unknown personal experience, no invented employer facts. JSON object with questions, each with category, question and answer.';
const categories = ['Technical', 'HR', 'Resume', 'Project', 'Role'];
const schema = z
  .object({
    questions: z
      .array(
        z.object({
          category: z.enum(categories),
          question: z.string().trim().min(8).max(500),
          answer: z.string().trim().min(12).max(1000),
        }),
      )
      .length(10),
  })
  .refine((item) => categories.every((c) => item.questions.filter((q) => q.category === c).length === 2));
const send = global.fetch;
let requests = 0;
global.fetch = async (...args) => {
  requests++;
  const response = await send(...args);
  console.log('Provider HTTP', response.status);
  if (response.ok) {
    const json = await response.clone().json();
    const choice = json.candidates?.[0];
    try {
      const value = JSON.parse(
        choice.content.parts
          .filter((p) => !p.thought)
          .map((p) => p.text)
          .join(''),
      );
      const parsed = schema.safeParse(value);
      if (!parsed.success)
        console.log(
          'validation',
          parsed.error.issues.map((e) => e.code).slice(0, 5),
          'count',
          value.questions?.length,
        );
    } catch {
      console.log('incomplete JSON');
    }
    console.log('Completion', choice?.finishReason, 'tokens', json.usageMetadata?.totalTokenCount);
  }
  if (!response.ok) {
    const result = await response
      .clone()
      .json()
      .catch(() => null);
    const code = result?.error?.status;
    if (typeof code === 'string' && /^[A-Z_]+$/.test(code)) console.log('Provider code', code);
  }
  return response;
};
const start = Date.now();
const result = await structured('live-check', prompt, schema, interviewFormat);
if (result) {
  const before = requests;
  const cached = await structured('live-check', prompt, schema, interviewFormat);
  const hit = cached === result && before === requests;
  const relevant = /join/i.test(JSON.stringify(result.data));
  console.log(
    'Validated questions',
    result.data.questions.length,
    'Provider',
    result.provider,
    'elapsed ms',
    Date.now() - start,
    'SQL topic',
    relevant,
    'cache hit',
    hit,
    'requests',
    requests,
  );
  if (!relevant || !hit) process.exitCode = 1;
} else {
  console.log(providerStatus().map((p) => [p.name, p.state, p.lastResult, p.retrySeconds]));
  process.exitCode = 1;
}
