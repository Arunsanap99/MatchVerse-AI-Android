export type Context = { role: string; company: string; skills: string[]; project: string; years: number };
export const categories = ['Technical', 'HR', 'Resume', 'Project', 'Role'] as const;
export type Question = { category: (typeof categories)[number]; question: string; answer: string };
export function prepare(c: Context): Question[] {
  const skill = c.skills[0] || 'your strongest skill';
  const project = c.project || 'a recent project or coursework';
  const role = c.role || 'your target role';
  const employer = c.company || 'this organization';
  return [
    {
      category: 'Technical',
      question: 'How would you isolate a problem involving ' + skill + '?',
      answer:
        'First I would reproduce it with the smallest input that fails. I would compare expected and actual behavior, test one change at a time and add a regression check.',
    },
    {
      category: 'Technical',
      question: 'What would make you choose an alternative to ' + skill + '?',
      answer:
        'I would compare the options on one realistic task, measuring quality, learning time and maintenance cost. I would explain which constraint mattered most and why.',
    },
    {
      category: 'HR',
      question: 'Why do you want to work at ' + employer + '?',
      answer:
        'I am interested in [specific product or responsibility] because [personal reason]. My experience with ' +
        skill +
        ' would help me contribute to [a requirement from the posting].',
    },
    {
      category: 'HR',
      question: 'When did feedback change how you worked?',
      answer:
        'On [real task], I initially chose [approach]. A teammate pointed out [specific issue]. I changed [action] and checked [observable outcome].',
    },
    {
      category: 'Resume',
      question: 'Which experience best demonstrates your readiness for ' + role + '?',
      answer:
        (c.years > 0 ? 'In my previous work' : 'During my coursework or independent work') +
        ', I took responsibility for [specific task]. I used ' +
        skill +
        ' to [action]. The outcome was [verifiable result].',
    },
    {
      category: 'Resume',
      question: 'How have you used ' + (c.skills[1] || skill) + ' beyond a tutorial?',
      answer:
        'I used it to solve [specific problem]. My contribution was [your own work]. I verified the result with [test or feedback].',
    },
    {
      category: 'Project',
      question: 'What was the hardest decision in ' + project + '?',
      answer:
        'I had to choose between [options]. The main constraint was [constraint]. I chose [option] because [evidence], and would revisit it if [condition].',
    },
    {
      category: 'Project',
      question: 'How would you improve ' + project + ' with another week?',
      answer:
        'I would identify the weakest outcome from tests or user feedback, choose one measurable improvement, and compare it with the original result.',
    },
    {
      category: 'Role',
      question: 'What would you do in your first month as ' + role + '?',
      answer:
        'I would learn how the team defines success, shadow a typical task, then deliver a small improvement and review it with the people affected.',
    },
    {
      category: 'Role',
      question: 'How would you prioritize two urgent requests at ' + employer + '?',
      answer:
        'I would confirm deadlines and impact, identify dependencies, agree on an order with the owners, and communicate what needs to move.',
    },
  ];
}
