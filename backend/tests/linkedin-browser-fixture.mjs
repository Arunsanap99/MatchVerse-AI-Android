import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import {
  extractLinkedInCardsFromPage,
  parseLinkedInJobCards,
} from '../dist/services/ingestion/linkedinAdapter.js';
import { resolveLeadWithEvidence } from '../dist/services/ingestion/leadResolver.js';

const FIXTURE_HTML = `<!doctype html>
<html>
<body>
  <ul id="jobs">
    <li>
      <div class="base-search-card" data-entity-urn="urn:li:jobPosting:9001">
        <a class="base-card__full-link" href="https://www.linkedin.com/jobs/view/9001?trk=public"></a>
        <h3 class="base-search-card__title">Software Engineer Intern</h3>
        <h4 class="base-search-card__subtitle">Zscaler</h4>
        <div class="base-search-card__metadata">
          <span class="job-search-card__location">Bengaluru, India (Remote)</span>
          <span class="job-search-card__salary-info">₹50,000/month</span>
          <span>Skills: Python, React, TypeScript, Docker</span>
          <time>1d ago</time>
        </div>
      </div>
    </li>
    <li>
      <div class="base-search-card" data-entity-urn="urn:li:jobPosting:9001">
        <a class="base-card__full-link" href="https://www.linkedin.com/jobs/view/9001"></a>
        <h3 class="base-search-card__title">Software Engineer Intern</h3>
        <h4 class="base-search-card__subtitle">Zscaler</h4>
        <div class="base-search-card__metadata">
          <span class="job-search-card__location">Bengaluru, India</span>
          <time>1d ago</time>
        </div>
      </div>
    </li>
    <li>
      <div class="base-search-card" data-entity-urn="urn:li:jobPosting:9002">
        <a class="base-card__full-link" href="https://www.linkedin.com/jobs/view/9002"></a>
        <h3 class="base-search-card__title">Sign in to view more jobs</h3>
        <h4 class="base-search-card__subtitle">LinkedIn</h4>
      </div>
    </li>
  </ul>
  <button class="infinite-scroller__show-more-button" onclick="loadMore()">See more jobs</button>
  <script>
    let loaded = false;
    function loadMore() {
      if (loaded) return;
      loaded = true;
      const ul = document.getElementById('jobs');
      const li = document.createElement('li');
      li.innerHTML = \`
        <div class="base-search-card" data-entity-urn="urn:li:jobPosting:9003">
          <a class="base-card__full-link" href="https://www.linkedin.com/jobs/view/9003?ref=more"></a>
          <h3 class="base-search-card__title">Graduate Backend Engineer</h3>
          <h4 class="base-search-card__subtitle">Unknown Startup Pvt Ltd</h4>
          <div class="base-search-card__metadata">
            <span class="job-search-card__location">Pune, India (Hybrid)</span>
            <span>Java, SQL, AWS</span>
            <time>3h ago</time>
          </div>
        </div>\`;
      ul.appendChild(li);
      document.querySelector('.infinite-scroller__show-more-button').remove();
    }
  </script>
</body>
</html>`;

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.setContent(FIXTURE_HTML, { waitUntil: 'domcontentloaded' });

  const rawCards = await extractLinkedInCardsFromPage(page, 50, 3);
  assert.equal(rawCards.length, 4, 'Expected 4 raw cards after clicking See more jobs');

  const { valid, rejected } = parseLinkedInJobCards(rawCards);
  assert.equal(valid.length, 2, 'Expected 2 unique valid jobs after dedup');
  assert.equal(rejected, 1, 'Expected 1 login prompt rejected');

  const first = valid[0];
  assert.equal(first.companyName, 'Zscaler');
  assert.equal(first.experienceLevel, 'internship');
  assert.equal(first.workMode, 'remote');
  assert.equal(first.salaryText, '₹50,000/month');
  assert.deepEqual(first.skills.sort(), ['docker', 'python', 'react', 'typescript']);
  assert.equal(first.sourceUrl, 'https://www.linkedin.com/jobs/view/9001');

  const second = valid[1];
  assert.equal(second.experienceLevel, 'fresher');
  assert.equal(second.workMode, 'hybrid');
  assert.deepEqual(second.skills.sort(), ['aws', 'java', 'sql']);

  // Verify official ATS resolution matches Zscaler and leaves Unknown Startup unresolved
  const verifiedCatalog = [
    {
      companyName: 'Zscaler',
      title: 'Software Engineer Intern',
      location: 'Bengaluru, India',
      applyUrl: 'https://job-boards.greenhouse.io/zscaler/jobs/9999999',
      sourceId: 'greenhouse',
    },
  ];
  const m1 = resolveLeadWithEvidence(first, verifiedCatalog);
  const m2 = resolveLeadWithEvidence(second, verifiedCatalog);
  assert.equal(m1.matched, true);
  assert.ok(m1.confidence >= 75);
  assert.equal(m2.matched, false);

  console.log(
    JSON.stringify(
      {
        status: 'PASS',
        browser: 'Chromium ' + browser.version(),
        rawExtracted: rawCards.length,
        validUnique: valid.length,
        duplicatesCollapsed: rawCards.length - valid.length - rejected,
        rejected,
        matchedOfficialAts: 1,
        unresolved: 1,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
