import confirmed from './confirmedBoards.json' with { type: 'json' };
import { isAggregatorListingHost, upgradeToDirectApplyEndpoint } from './directApply.js';
import { stripHtml } from './validator.js';
import { getSupabaseAdminClient } from '../../lib/supabase.js';
import { fetchAtsBoard } from './adapters/ats.js';
import { EXPANDED_NEW_ATS_IDS, EXPANDED_NEW_ATS_BOARDS, fetchExpandedNewAtsBoard, isApprovedExpandedAtsUrl, type ExpandedNewAtsType } from './adapters/expandedAts.js';
import type { RawJobCandidate } from './types.js';

const curated = [
  ['bamboohr','kiln','Kiln'],
  ['jazzhr','h2oai','H2O.ai'],
  ['jazzhr','procdna','ProcDNA'],
  ['jazzhr','kmkconsultinginc','KMK Consulting, Inc.'],
  ['jazzhr','arangodb','Arango'],
  ['jazzhr','firstadvantage','First Advantage'],
  ['jazzhr','ebizon','Ebizon'],
  ['jazzhr','serverhubhr','ServerHub'],
  ['greenhouse','alphasense','AlphaSense'],
  ['greenhouse','anthropic','Anthropic'],
  ['greenhouse','yugabyte','Yugabyte'],
  ['greenhouse','newrelic','New Relic'],
  ['greenhouse','mixpanel','Mixpanel'],
  ['greenhouse','druva','Druva'],
  ['workable','trexquant','Trexquant Investment'],
  ['smartrecruiters','Freshworks','Freshworks'],
  ['smartrecruiters','wayfair','Wayfair'],
  ['ashby', 'bunch', 'bunch'],
  ['bamboohr', 'cubecare', 'Cube Care'],
  ['greenhouse', 'gitlab', 'GitLab'],
  ['greenhouse', 'okta', 'Okta'],
  ['greenhouse', 'datadog', 'Datadog'],
  ['greenhouse', 'zscaler', 'Zscaler'],
  ['greenhouse', 'purestorage', 'Pure Storage'],
  ['ashby', 'notion', 'Notion'],
  ['ashby', 'atlan', 'Atlan'],
  ['ashby', 'openai', 'OpenAI'],
  ['greenhouse', 'airbnb', 'Airbnb'],
  ['greenhouse', 'stripe', 'Stripe'],
  ['greenhouse', 'rubrik', 'Rubrik'],
  ['greenhouse', 'mongodb', 'MongoDB'],
  ['lever', 'meesho', 'Meesho'],
  ['lever', 'paytm', 'Paytm'],
  ['ashby', 'sarvam', 'Sarvam AI'],
  ['greenhouse', 'razorpaysoftwareprivatelimited', 'Razorpay'],
  ['greenhouse', 'twilio', 'Twilio'],
  ['greenhouse', 'deliveroo', 'Deliveroo'],
  ['lever', 'cred', 'CRED'],
  ['greenhouse', 'groww', 'Groww'],
  ['lever', 'palantir', 'Palantir'],
  ['ashby', 'linear', 'Linear'],
  ['ashby', 'aiprise', 'AiPrise'],
  ['recruitee', 'bunq', 'bunq'],
  ['greenhouse', 'grafanalabs', 'Grafana Labs'],
  ['greenhouse', 'vercel', 'Vercel'],
  ['ashby', 'supabase', 'Supabase'],
  ['ashby', 'ramp', 'Ramp'],
  ['ashby', 'cohere', 'Cohere'],
  ['ashby', 'modal', 'Modal'],
  ['ashby', 'vanta', 'Vanta'],
  ['ashby', 'resend', 'Resend'],
  ['lever', 'hevo', 'Hevo Data'],
  ['greenhouse', 'inmobi', 'InMobi'],
  ['greenhouse', 'hackerrank', 'HackerRank'],
  ['greenhouse', 'glance', 'Glance'],
  ['lever', 'zeta', 'Zeta'],
  ['lever', 'wealthfront', 'Wealthfront'],
  ['ashby', 'coderabbit', 'CodeRabbit'],
  ['ashby', 'opengov', 'OpenGov'],
  ['ashby', 'futureworks', 'FutureWorks'],
  ['greenhouse', 'point72', 'Point72'],
  ['greenhouse', 'intercom', 'Intercom'],
  ['greenhouse', 'gusto', 'Gusto'],
  ['greenhouse', 'mercury', 'Mercury'],
  ['greenhouse', 'discord', 'Discord'],
  ['greenhouse', 'airtable', 'Airtable'],
  ['ashby', 'langchain', 'LangChain'],
  ['ashby', 'elevenlabs', 'ElevenLabs'],
  ['ashby', 'replit', 'Replit'],
  ['ashby', 'merge', 'Merge'],
  ['ashby', 'posthog', 'PostHog'],
  ['ashby', 'mintlify', 'Mintlify'],
  ['ashby', 'zapier', 'Zapier'],
  ['ashby', 'neon', 'Neon'],
  ['greenhouse', 'braze', 'Braze'],
  ['greenhouse', 'canonical', 'Canonical'],
  ['greenhouse', 'affirm', 'Affirm'],
  ['greenhouse', 'reddit', 'Reddit'],
  ['greenhouse', 'scaleai', 'Scale AI'],
  ['greenhouse', 'pagerduty', 'PagerDuty'],
  ['greenhouse', 'twitch', 'Twitch'],
  ['greenhouse', 'checkr', 'Checkr'],
  ['greenhouse', 'chime', 'Chime'],
  ['ashby', 'harvey', 'Harvey'],
  ['ashby', 'cognition', 'Cognition'],
  ['ashby', 'baseten', 'Baseten'],
  ['ashby', 'temporal', 'Temporal'],
  ['ashby', 'lovable', 'Lovable'],
  ['ashby', 'suno', 'Suno'],
  ['ashby', 'runway', 'Runway'],
  ['lever', 'zoox', 'Zoox'],
  ['lever', 'outreach', 'Outreach'],
  ['smartrecruiters', 'WesternDigital', 'Western Digital'],
  ['greenhouse', 'cloudflare', 'Cloudflare'],
  ['greenhouse', 'coinbase', 'Coinbase'],
  ['greenhouse', 'figma', 'Figma'],
  ['greenhouse', 'databricks', 'Databricks'],
  ['greenhouse', 'brex', 'Brex'],
  ['greenhouse', 'gleanwork', 'Glean'],
  ['greenhouse', 'instacart', 'Instacart'],
  ['greenhouse', 'dropbox', 'Dropbox'],
  ['greenhouse', 'sumologic', 'Sumo Logic'],
  ['greenhouse', 'netlify', 'Netlify'],
  ['greenhouse', 'planetscale', 'PlanetScale'],
  ['greenhouse', 'cockroachlabs', 'Cockroach Labs'],
  ['greenhouse', 'lattice', 'Lattice'],
  ['greenhouse', 'duolingo', 'Duolingo'],
  ['greenhouse', 'khanacademy', 'Khan Academy'],
  ['ashby', 'perplexity', 'Perplexity'],
  ['ashby', 'vapi', 'Vapi'],
  ['ashby', 'pinecone', 'Pinecone'],
  ['ashby', 'fireworks', 'Fireworks AI'],
  ['ashby', 'cerebras', 'Cerebras'],
  ['ashby', 'decagon', 'Decagon'],
  ['ashby', 'mercor', 'Mercor'],
  ['ashby', 'hex', 'Hex'],
  ['ashby', 'sentry', 'Sentry'],
  ['ashby', 'render', 'Render'],
  ['ashby', 'railway', 'Railway'],
  ['ashby', 'clerk', 'Clerk'],
  ['ashby', 'inngest', 'Inngest'],
  ['ashby', 'livekit', 'LiveKit'],
  ['ashby', 'deepgram', 'Deepgram'],
  ['lever', 'matchgroup', 'Match Group'],
  ['smartrecruiters', 'BoschGroup', 'Bosch Group'],
  ['workable', 'seekho', 'Seekho'],
  ['greenhouse', 'pinterest', 'Pinterest'],
  ['greenhouse', 'lyft', 'Lyft'],
  ['greenhouse', 'sofi', 'SoFi'],
  ['greenhouse', 'fivetran', 'Fivetran'],
  ['greenhouse', 'tailscale', 'Tailscale'],
  ['greenhouse', 'launchdarkly', 'LaunchDarkly'],
  ['greenhouse', 'algolia', 'Algolia'],
  ['greenhouse', 'asana', 'Asana'],
  ['greenhouse', 'klaviyo', 'Klaviyo'],
  ['greenhouse', 'toast', 'Toast'],
  ['ashby', 'llamaindex', 'LlamaIndex'],
  ['ashby', 'midjourney', 'Midjourney'],
  ['ashby', 'pika', 'Pika'],
  ['ashby', 'e2b', 'E2B'],
  ['ashby', 'workos', 'WorkOS'],
  ['ashby', 'attio', 'Attio'],
  ['ashby', 'claylabs', 'Clay'],
  ['ashby', 'granola', 'Granola'],
  ['ashby', 'sierra', 'Sierra'],
  ['ashby', 'writer', 'Writer'],
  ['ashby', 'dust', 'Dust'],
  ['lever', 'fampay', 'FamPay'],
  ['lever', 'fi', 'Fi Money'],
  ['smartrecruiters', 'Continental', 'Continental'],
  ['smartrecruiters', 'NielsenIQ', 'NielsenIQ'],
  ['workday', 'salesforce:wd12:External_Career_Site', 'Salesforce'],
  ['rippling', 'rippling', 'Rippling'],
  ['personio', 'personio', 'Personio'],
  ['greenhouse', 'roblox', 'Roblox'],
  ['greenhouse', 'epicgames', 'Epic Games'],
  ['greenhouse', 'monzo', 'Monzo'],
  ['greenhouse', 'wise', 'Wise'],
  ['greenhouse', 'n26', 'N26'],
  ['greenhouse', 'honeycomb', 'Honeycomb'],
  ['greenhouse', 'fastly', 'Fastly'],
  ['greenhouse', 'starburst', 'Starburst'],
  ['greenhouse', 'snorkelai', 'Snorkel AI'],
  ['greenhouse', 'tenstorrent', 'Tenstorrent'],
  ['greenhouse', 'mozilla', 'Mozilla'],
  ['greenhouse', 'wikimedia', 'Wikimedia Foundation'],
  ['greenhouse', 'flexport', 'Flexport'],
  ['greenhouse', 'samsara', 'Samsara'],
  ['greenhouse', 'nuro', 'Nuro'],
  ['ashby', 'cartesia', 'Cartesia'],
  ['ashby', 'bland', 'Bland AI'],
  ['ashby', 'mem0', 'Mem0'],
  ['ashby', 'composio', 'Composio'],
  ['ashby', 'braintrust', 'Braintrust'],
  ['ashby', 'patronus', 'Patronus AI'],
  ['ashby', 'warp', 'Warp'],
  ['ashby', 'knock', 'Knock'],
  ['ashby', 'svix', 'Svix'],
  ['ashby', 'infisical', 'Infisical'],
  ['ashby', 'depot', 'Depot'],
  ['ashby', 'speakeasy', 'Speakeasy'],
  ['ashby', 'reducto', 'Reducto'],
  ['ashby', 'unstructured', 'Unstructured'],
  ['ashby', 'weaviate', 'Weaviate'],
  ['ashby', 'lancedb', 'LanceDB'],
  ['ashby', 'motherduck', 'MotherDuck'],
  ['ashby', 'clickhouse', 'ClickHouse'],
  ['ashby', 'openrouter', 'OpenRouter'],
  ['lever', 'rigetti', 'Rigetti'],
  ['lever', 'binance', 'Binance'],
  ['lever', 'animocabrands', 'Animoca Brands'],
  ['smartrecruiters', 'Sutherland', 'Sutherland'],
  ['smartrecruiters', 'Eurofins', 'Eurofins'],
  ['smartrecruiters', 'AveryDennison', 'Avery Dennison'],
  ['smartrecruiters', 'Experian', 'Experian'],
  ['breezy', 'breezy', 'Breezy HR'],
  ['pinpoint', 'atombank', 'Atom Bank'],
  ['pinpoint', 'lendable', 'Lendable'],
  ['teamtailor', 'career.teamtailor.com', 'Teamtailor'],
  ['manatal', 'manatal', 'Manatal'],
  ['greenhouse', 'capco', 'Capco'],
  ['greenhouse', 'nice', 'NICE'],
  ['pinpoint', 'kpmg', 'KPMG'],
  ['greenhouse', 'konradgroup', 'Konrad Group'],
  ['greenhouse', 'guidepoint', 'Guidepoint'],
  ['greenhouse', 'ethos', 'Ethos'],
  ['greenhouse', 'karya', 'Karya'],
  ['greenhouse', 'zetaglobal', 'Zeta Global'],
  ['greenhouse', 'anaplan', 'Anaplan'],
  ['greenhouse', 'imc', 'IMC'],
  ['ashby', 'meraki-labs', 'Meraki Labs'],
  ['lever', 'neuron7', 'Neuron7'],
  ['greenhouse', '66degrees', '66degrees'],
  ['greenhouse', 'alphasenseindia', 'AlphaSense India'],
  ['greenhouse', 'insurityindia', 'Insurity India'],
  ['ashby', 'anyscale', 'Anyscale'],
  ['greenhouse', 'uberfreight', 'Uber Freight'],
  ['greenhouse', 'quberesearchandtechnologies', 'Qube Research & Technologies'],
  ['ashby', 'plaid', 'Plaid'],
  ['greenhouse', 'andurilindustries', 'Anduril Industries'],
  ['ashby', 'Snowflake', 'Snowflake'],
  ['lever', 'scaleway', 'Scaleway'],
  ['greenhouse', 'coherehealth', 'Cohere Health'],
  ['workable', 'remote-raven', 'Remote Raven'],
  ['recruitee', '11bitstudios', '11 bit studios'],
  ['recruitee', 'amilia', 'Amilia'],
  ['recruitee', 'anchr', 'Anchr'],
  ['recruitee', 'academyofdigitalindustries', 'Academy of Digital Industries'],
  ['recruitee', '12build', '12Build'],
  ['rippling', 'aeris-communications-inc', 'Aeris Communications'],
  ['rippling', 'aalyria-careers', 'Aalyria'],
  ['rippling', 'accelerant', 'Accelerant'],
  ['rippling', 'absencesoft', 'AbsenceSoft'],
  // --- Verified ATS coverage expansion (live HTTP 200 + job data verified) ---
  ['workday', 'capitalone:wd12:Capital_One', 'Capital One'],
  ['workday', 'disney:wd5:disneycareer', 'Disney'],
  ['workable', 'fortanix', 'Fortanix'],
  ['workable', 'youtrip', 'YouTrip'],
  ['workable', 'zenara-health', 'Zenara Health'],
  ['workable', 'mercari', 'Mercari'],
  ['teamtailor', 'imaginarycloud', 'Imaginary Cloud'],
  ['teamtailor', 'polestar', 'Polestar'],
  ['teamtailor', 'storytel', 'Storytel'],
  ['teamtailor', 'starship', 'Starship'],
  ['breezy', 'ninjaholdings', 'NinjaHoldings'],
  ['breezy', 'adquick', 'AdQuick'],
  ['breezy', 'serious-development', 'Serious Development'],
  ['breezy', 'euler', 'Euler'],
  ['breezy', 'strive', 'Strive'],
  ['recruitee', 'chaos', 'Chaos'],
  ['recruitee', 'enersee', 'Enersee'],
  ['recruitee', 'miaplatform', 'Mia-Platform'],
  ['recruitee', 'aikidosecurity', 'Aikido Security'],
  ['recruitee', 'toku', 'Toku'],
  ['recruitee', 'holepunch', 'Holepunch'],
  ['recruitee', 'prismic', 'Prismic'],
  ['pinpoint', 'oaknorth', 'OakNorth'],
  ['pinpoint', 'cazoo', 'Cazoo'],
  // --- Phase 2 verified India & remote tech boards ---
  ['ashby', 'level-ai', 'Level AI'],
  ['ashby', 'smallest', 'Smallest AI'],
  ['ashby', 'overview', 'Overview Corporation'],
  ['workable', 'astrome-technologies', 'Astrome Technologies'],
  ['workable', 'accurant', 'Accurant International'],
  ['workable', 'weatherbug', 'WeatherBug'],
  ['workable', 'ajaia', 'AJAIA'],
  // --- Live-verified official public ATS boards (2026-12-28) ---
  ['greenhouse', 'nebius', 'Nebius'],
  ['ashby', 'clera', 'Clera'],
  ['ashby', 'intonate', 'Intonate'],
  ['ashby', 'halter', 'Halter'],
  ['greenhouse', 'celonis', 'Celonis'],
  ['greenhouse', 'mineralystherapeutics', 'Mineralys Therapeutics'],
  ['greenhouse', 'boulevard', 'Boulevard'],
  ['greenhouse', 'verve', 'Verve'],
  ['ashby', 'lio', 'Lio'],
  ['greenhouse', 'smartsheet', 'Smartsheet'],
  ['greenhouse', 'oscar', 'Oscar'],
  ['greenhouse', 'scopely', 'Scopely'],
  ['greenhouse', 'precisionmedicinegroup', 'Precision Medicine Group'],
  ['ashby', 'qonto', 'Qonto'],
  ['ashby', 'resonance', 'Resonance'],
  ['greenhouse', 'consilio', 'Consilio LLC'],
  ['ashby', 'webai', 'webAI'],
  ['greenhouse', 'jamf', 'Jamf'],
  ['greenhouse', 'careerteam', 'Career Team'],
  ['greenhouse', 'thinkacademyus', 'Think Academy US'],
  ['greenhouse', 'pingidentity', 'Ping Identity'],
  ['ashby', 'lemonade', 'Lemonade'],
  ['ashby', 'vultr', 'Vultr'],
  ['ashby', 'rohlik', 'Rohlik'],
  ['ashby', 'arago', 'Arago'],
  ['ashby', 'stackfuel', 'Stackfuel'],
  ['greenhouse', 'charlesriverassociates', 'Charles River Associates'],
  ['ashby', 'carwow', 'Carwow'],
  ['greenhouse', 'hellofresh', 'HelloFresh'],
  ['ashby', 'voodoo', 'Voodoo'],
  ['greenhouse', 'motive', 'Motive'],
] as const;
type Board = readonly [typeof curated[number][0], string, string];
export const boards: Board[] = [...curated];
const CONFIRMED_ALLOWED_TYPES = new Set<Board[0]>([
  'greenhouse',
  'smartrecruiters',
  'ashby',
  'lever',
  'workable',
]);
for (const entry of confirmed as Array<{type:string;slug:string;name:string}>) {
  if (CONFIRMED_ALLOWED_TYPES.has(entry.type as Board[0]) &&
      !boards.some(([type, slug]) => type === entry.type && slug === entry.slug)) {
    boards.push([entry.type as Board[0], entry.slug, entry.name]);
  }
}
const hosts: Record<string, string[]> = {
  workable: ['apply.workable.com'],
  smartrecruiters: ['jobs.smartrecruiters.com'],
  lever: ['jobs.lever.co'],
  ashby: ['jobs.ashbyhq.com'],
  bamboohr: boards.filter(([type])=>type==='bamboohr').map(([,slug])=>slug+'.bamboohr.com'),
  jazzhr: boards.filter(([type])=>type==='jazzhr').map(([,slug])=>slug+'.applytojob.com'),
  greenhouse: ['job-boards.eu.greenhouse.io', 'job-boards.greenhouse.io', 'boards.greenhouse.io'],
  recruitee: [
    'careers.bunq.com',
    'careers.chaos.com',
    'careers.toku.co',
    ...boards.filter(([type])=>type==='recruitee').map(([,slug])=>slug+'.recruitee.com'),
  ],
  rippling: ['ats.rippling.com'],
  personio: boards.filter(([type])=>type==='personio').map(([,slug])=>slug+'.jobs.personio.de'),
  workday: boards.filter(([type])=>type==='workday').map(([,slug])=>{
    const [company,wd]=slug.split(':');
    return `${company}.${wd}.myworkdayjobs.com`;
  }),
  breezy: boards.filter(([type])=>type==='breezy').map(([,slug])=>slug+'.breezy.hr'),
  pinpoint: boards.filter(([type])=>type==='pinpoint').map(([,slug])=>slug+'.pinpointhq.com'),
  teamtailor: [
    'teamtailor.imaginarycloud.com',
    'jobs.storytel.com',
    ...boards.filter(([type])=>type==='teamtailor').map(([,slug])=>slug.includes('.')?slug:slug+'.teamtailor.com'),
  ],
  manatal: ['www.careers-page.com'],
};
const norm = (v: string) => v.trim().toLowerCase().replace(/\s+/g, ' ');
export function boardFor(source: string, company: string, url: string) {
  try {
    const u = new URL(url);
    if (source === 'greenhouse' && /^\?gh_jid=\d+$/.test(u.search)) {
      const id = u.search.slice(8);
      const urls: Record<string, string> = {
        druva: 'https://www.druva.com/why-druva/explore/careers/jobs/' + id + '/',
        stripe: 'https://stripe.com/jobs/search',
        okta: 'https://www.okta.com/company/careers/job-listing/',
        datadog: 'https://careers.datadoghq.com/detail/' + id + '/',
        airbnb: 'https://careers.airbnb.com/positions/' + id,
        rubrik: 'https://www.rubrik.com/company/careers/departments/job.' + id,
        mongodb: 'https://www.mongodb.com/careers/job/',
        point72: 'https://boards.greenhouse.io/point72/jobs/' + id,
        chime: 'https://boards.greenhouse.io/chime/jobs/' + id,
        cloudflare: 'https://boards.greenhouse.io/cloudflare/jobs/' + id,
        coinbase: 'https://www.coinbase.com/careers/positions/' + id,
        figma: 'https://boards.greenhouse.io/figma/jobs/' + id,
        databricks: 'https://databricks.com/company/careers/open-positions/job',
        brex: 'https://www.brex.com/careers/' + id,
        instacart: 'https://instacart.careers/job/',
        dropbox: 'https://jobs.dropbox.com/listing/' + id,
        cockroachlabs: 'https://www.cockroachlabs.com/careers/job/',
        lattice: 'https://lattice.com/job',
        duolingo: 'https://careers.duolingo.com/jobs/' + id,
        pinterest: 'https://www.pinterestcareers.com/jobs/',
        lyft: 'https://app.careerpuck.com/job-board/lyft/job/' + id,
        sofi: 'https://sofi.com/careers/job/' + id,
        fivetran: 'https://www.fivetran.com/careers/job',
        asana: 'https://www.asana.com/jobs/apply/' + id,
        klaviyo: 'https://www.klaviyo.com/careers/jobs/' + id,
        toast: 'https://careers.toasttab.com/jobs',
        roblox: 'https://careers.roblox.com/jobs/' + id,
        epicgames: 'https://epicgames.com/careers/jobs/' + id,
        n26: 'https://n26.com/en-eu/careers/positions/' + id,
        fastly: 'https://www.fastly.com/about/jobs/apply',
        snorkelai: 'https://job-boards.greenhouse.io/snorkelai/jobs/' + id,
        samsara: 'https://www.samsara.com/company/careers/roles/' + id,
        nuro: 'https://nuro.ai/careersitem',
        nice: 'https://boards.eu.greenhouse.io/nice/jobs/' + id,
        konradgroup: 'https://www.konrad.com/careers/job/' + id,
      };
      return boards.find(
        ([type, slug, name]) =>
          type === source && norm(name) === norm(company) && urls[slug] && urls[slug] + u.search === url,
      );
    }
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      u.search ||
      u.hash ||
      !hosts[source]?.includes(u.hostname)
    )
      return;
    return boards.find(
      ([type, slug, name]) =>
        type === source &&
        norm(company) === norm(name) &&
        (type === 'bamboohr' ? u.hostname === slug+'.bamboohr.com' && /^\/careers\/\d+$/.test(u.pathname) : type === 'jazzhr' ? u.hostname === slug+'.applytojob.com' && /^\/apply\/[a-z0-9]+\/[\w%-]+$/i.test(u.pathname) : type === 'workable'
          ? /^\/j\/[A-Z0-9]{10}$/.test(u.pathname)
          : type === 'recruitee'
            ? /^\/o\/[a-z0-9-]+$/i.test(u.pathname)
            : type === 'rippling'
              ? new RegExp('^/' + slug + '/jobs/[a-f0-9-]{36}$', 'i').test(u.pathname)
              : type === 'personio'
                ? /^\/job\/[0-9]+$/.test(u.pathname)
                : type === 'workday'
                  ? (() => {
                      const [company, wd, site] = slug.split(':');
                      return (
                        u.hostname === `${company}.${wd}.myworkdayjobs.com` &&
                        new RegExp(`^/${site}/job/.+`).test(u.pathname)
                      );
                    })()
                  : type === 'breezy'
                    ? /^\/p\/[a-f0-9]+-[a-z0-9-]+$/i.test(u.pathname)
                    : type === 'pinpoint'
                      ? /^\/en\/postings\/[a-f0-9-]{36}$/i.test(u.pathname)
                      : type === 'teamtailor'
                        ? /^\/jobs\/[0-9]+-[a-z0-9-]+$/i.test(u.pathname)
                        : type === 'manatal'
                          ? new RegExp('^/' + slug + '/job/[a-z0-9]+$', 'i').test(u.pathname)
                          : new RegExp('^/' + slug + (type === 'greenhouse' ? '/jobs/[0-9]+' :
                            type === 'smartrecruiters' ? '/[0-9]{12,20}' : '/[a-f0-9-]{36}') + '$', type === 'ashby' ? 'i' : '').test(u.pathname)),
    );
  } catch {
    return;
  }
}
const PUBLIC_FEED_HOSTS: Record<string, string[]> = {
  jobbank_canada: ['www.jobbank.gc.ca'],
  remotive: ['remotive.com', 'www.remotive.com'],
  arbeitnow: [
    'arbeitnow.com',
    'www.arbeitnow.com',
    'arbeitnow.co.uk',
    'www.arbeitnow.co.uk',
    'arbeitnow.fr',
    'www.arbeitnow.fr',
    'arbeitnow.ch',
    'www.arbeitnow.ch',
    'arbeitnow.nl',
    'www.arbeitnow.nl',
  ],
  himalayas: ['himalayas.app', 'www.himalayas.app'],
  jobicy: ['jobicy.com', 'www.jobicy.com'],
  remoteok: ['remoteok.com', 'www.remoteok.com', 'remoteok.io'],
  weworkremotely: ['weworkremotely.com', 'www.weworkremotely.com'],
  workingnomads: ['workingnomads.com', 'www.workingnomads.com'],
  himalayas_search: ['himalayas.app', 'www.himalayas.app'],
  jobspresso: ['jobspresso.co', 'www.jobspresso.co'],
  nodesk: ['nodesk.co', 'www.nodesk.co'],
  jobtech_sweden: ['arbetsformedlingen.se', 'jobsearch.api.jobtechdev.se'],
  devsunite: ['devsunite.com', 'www.devsunite.com'],
};

const ATS_DIRECT_HOSTS = new Set([
  'boards.greenhouse.io',
  'job-boards.greenhouse.io',
  'job-boards.eu.greenhouse.io',
  'jobs.lever.co',
  'jobs.ashbyhq.com',
  'apply.workable.com',
  'jobs.smartrecruiters.com',
  'myworkdayjobs.com',
]);

export function isApprovedPublicFeedUrl(source: string, url: string): boolean {
  if (EXPANDED_NEW_ATS_IDS.has(source as ExpandedNewAtsType)) {
    return isApprovedExpandedAtsUrl(source, url);
  }
  if (source === 'turbohire') {
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
      const host = u.hostname.toLowerCase();
      if (!host.endsWith('.turbohire.co') || host === 'turbohire.co') return false;
      if (/(^|\.)(localhost|local|internal)$/i.test(host)) return false;
      return /^\/job\/publicjobs\/[A-Za-z0-9%._-]+$/.test(u.pathname) || u.pathname === '/dashboardv2';
    } catch {
      return false;
    }
  }
  if (source === 'hiredoor') {
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
      if (u.username || u.password || u.port) return false;
      const host = u.hostname.toLowerCase();
      if (/(^|\.)(localhost|local|internal)$/i.test(host) || host.includes('hiredoor')) return false;
      return true;
    } catch {
      return false;
    }
  }
  if (!Object.hasOwn(PUBLIC_FEED_HOSTS, source) && source !== 'hackernews') return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    const host = u.hostname.toLowerCase();
    if (/(^|\.)(localhost|local|internal)$/i.test(host)) return false;
    if(source==='jobbank_canada')return host==='www.jobbank.gc.ca' && /^\/jobsearch\/jobposting\/\d+$/.test(u.pathname) && !u.search && !u.hash;
    if (source === 'hackernews') return Object.hasOwn(employerHosts,host) && !u.search && !u.hash && /^\/jobs\/[a-z0-9-]+$/.test(u.pathname);
    if (source === 'devsunite') return (host === 'devsunite.com' || host === 'www.devsunite.com') && !u.search && !u.hash && /^\/jobs\/[a-z0-9-]+$/i.test(u.pathname);
    const allowed = PUBLIC_FEED_HOSTS[source] ?? [];
    if (allowed.includes(host)) return true;
    if (ATS_DIRECT_HOSTS.has(host) || host.endsWith('.myworkdayjobs.com')) return true;
    return false;
  } catch {
    return false;
  }
}

// A community comment is a lead. Only approved boards or confirmed employer pages can publish.
const employerHosts:Record<string,string> = {'spendai.com':'SpendAi'};
export async function checkCommunityPosting(company:string,title:string,url:string){
  if(!isApprovedPublicFeedUrl('hackernews',url))return false;
  const u=new URL(url);
  const employer=employerHosts[u.hostname];
  if(!employer||norm(employer)!==norm(company))return false;
  const response=await fetch(url,{redirect:'error',headers:{'User-Agent':'MatchVerse-Bot/0.1'},signal:AbortSignal.timeout(10000)});
  if(!response.ok||!response.headers.get('content-type')?.includes('text/html'))return false;
  const label=/<title[^>]*>([^<]+)<\/title>/i.exec(await response.text())?.[1]||'';
  return norm(label).includes(norm(employer))&&norm(label.split('|')[0])===norm(title);
}

export function verifier(fetchBoard = fetchAtsBoard) {
  async function readFeed(target: Parameters<typeof fetchAtsBoard>[0]) {
    try {
      const rows = await fetchBoard(target);
      if (rows.length) return rows;
      throw Error('empty ATS response');
    } catch (error) {
      if (!(error instanceof Error) || !(
        error.message === 'empty ATS response' || error instanceof SyntaxError || error.name === 'TimeoutError' || error.message === 'fetch failed' ||
        /^HTTP 50[0234] /.test(error.message)
      )) throw error;
      await new Promise(resolve => setTimeout(resolve, 1200));
      return fetchBoard(target);
    }
  }
  // Bound simultaneous board requests while sharing a single result per board.
  const slots: Promise<void>[] = Array.from({length: process.env.RENDER_GIT_COMMIT ? 1 : 4}, () => Promise.resolve());
  let nextSlot = 0;
  function scheduled(target: Parameters<typeof fetchAtsBoard>[0]) {
    const index = nextSlot++ % slots.length;
    const result = slots[index].then(() => readFeed(target)).then(rows=>rows.map(({sourceId,title,applyUrl,jobDetailsUrl,companyCareersUrl,expiresAt})=>({sourceId,title,applyUrl,jobDetailsUrl,companyCareersUrl,expiresAt})));
    slots[index] = result.then(() => undefined, () => undefined);
    return result.catch((error: unknown) => {
      const reason = error instanceof Error ? (/^HTTP [0-9]{3}/.exec(error.message)?.[0] ||
        (error.name === 'TimeoutError' ? 'timeout' : 'feed unavailable')) : 'feed unavailable';
      console.warn(JSON.stringify({event:'scan.board_error',source:target.atsType,board:target.identifier,reason}));
      throw error;
    });
  }
  const feeds = new Map<string, Promise<RawJobCandidate[]>>();
  return async (row: {
    source_id: string;
    company_name: string;
    apply_url: string;
    title: string;
    expires_at?: string | null;
  }) => {
    if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) return 'dead';
    let submitted: URL;
    try { submitted = new URL(row.apply_url); } catch { return 'invalid'; }
    if (submitted.protocol !== 'https:' || submitted.username || submitted.password || submitted.port || submitted.hash ||
      (submitted.search && !/^\?gh_jid=\d+$/.test(submitted.search))) return 'invalid';
    const details = upgradeToDirectApplyEndpoint(row.apply_url).jobDetailsUrl;
    if (isAggregatorListingHost(submitted.hostname)) return 'invalid';
    const employerBoards = boards.filter(board => norm(board[2]) === norm(row.company_name));
    const b = boardFor(row.source_id, row.company_name, details)
      ?? employerBoards.map(board => boardFor(board[0], row.company_name, details)).find(Boolean)
      ?? (employerBoards.length === 1 ? employerBoards[0] : undefined);
    if (!b) {
      const expanded = EXPANDED_NEW_ATS_BOARDS.find(target =>
        norm(target.companyName) === norm(row.company_name) && isApprovedExpandedAtsUrl(target.sourceId, details));
      if (!expanded) return 'invalid';
      const key = expanded.sourceId + '/' + expanded.identifier;
      if (!feeds.has(key)) {
        const slot = nextSlot++ % slots.length;
        const request = slots[slot].then(() => fetchExpandedNewAtsBoard(expanded));
        slots[slot] = request.then(() => undefined, () => undefined);
        feeds.set(key, request);
      }
      try {
        const postings = await feeds.get(key)!;
        if (!postings.length) return 'error';
        return postings.some(job => job.applyUrl === row.apply_url &&
          norm(stripHtml(job.title) || '') === norm(row.title) &&
          (!job.expiresAt || Date.parse(job.expiresAt) > Date.now())) ? 'ok' : 'invalid';
      } catch (err) {
        if (err instanceof Error && /^HTTP (403|429)\b/.test(err.message)) return 'blocked';
        return 'error';
      }
    }
    const [atsType, identifier, companyName] = b;
    const key = atsType + '/' + identifier;
    if (!feeds.has(key)) feeds.set(key, scheduled({ atsType, identifier, companyName }));
    try {
      const jobs = await feeds.get(key)!;
      if (!jobs.length) return 'error';
      const active = jobs.filter(j => norm(stripHtml(j.title) || '') === norm(row.title) &&
        (!j.expiresAt || Date.parse(j.expiresAt) > Date.now()));
      if (active.some(j => j.applyUrl === row.apply_url || j.jobDetailsUrl === row.apply_url)) return 'ok';
      if (active.length === 1 && active[0].companyCareersUrl === row.apply_url) return 'ok';
      return 'invalid';
    } catch (err) {
      if (err instanceof Error && /^HTTP (403|429)\b/.test(err.message)) return 'blocked';
      return 'error';
    }
  };
}
export const BOARDS_VERSION = boards.length;

export async function revalidatePublishedJobs(options?: {
  limit?: number;
  applyStatusUpdates?: boolean;
  allowBulkHide?: boolean;
  maxHideFraction?: number;
}) {
  const db = getSupabaseAdminClient();
  if (!db) throw Error('Admin database unavailable');
  const summary = {
    boardsVersion: BOARDS_VERSION,
    totalChecked: 0,
    liveOk: 0,
    atsDirect: 0,
    expiredDead: 0,
    blockedOrRateLimited: 0,
    timedOutOrError: 0,
    invalidQuarantined: 0,
    anomalyGuardTriggered: false,
  };
  const check = verifier();
  const cutoff = new Date().toISOString();
  const limit = options?.limit ?? 500;
  let recovered = 0;
  let unresolved = 0;
  let cursor = '';
  while (summary.totalChecked < limit) {
    let query = db.from('jobs')
      .select('id,source_id,company_name,title,apply_url,expires_at,status,updated_at')
      .in('status', ['draft','published']).lte('vacancy_retry_at', cutoff)
      .order('id').limit(Math.min(100, limit - summary.totalChecked));
    if (cursor) query = query.gt('id', cursor);
    const page = await query;
    if (page.error) throw page.error;
    if (!page.data?.length) break;
    cursor = page.data[page.data.length - 1].id;
    for (const row of page.data) {
      const state = await check(row);
      summary.totalChecked++;
      const ok = state === 'ok';
      if (ok) { summary.liveOk++; summary.atsDirect++; }
      else if (state === 'dead') summary.expiredDead++;
      else if (state === 'blocked') summary.blockedOrRateLimited++;
      else if (state === 'error') summary.timedOutOrError++;
      else summary.invalidQuarantined++;
      if (options?.applyStatusUpdates === false) continue;
      const now = Date.now();
      // HTTP 429/403 is temporarily unverified: preserve current status and retry in 6h.
      if (state === 'blocked') {
        const retryUpdate = await db.from('jobs').update({
          vacancy_retry_at: new Date(now + 6 * 3600000).toISOString(),
        }).eq('id', row.id).eq('status', row.status).eq('updated_at', row.updated_at).select('id,status');
        if (retryUpdate.error) throw retryUpdate.error;
        continue;
      }
      const expired = row.expires_at && Date.parse(row.expires_at) <= now;
      const update = await db.from('jobs').update({
        status: ok ? 'published' : expired ? 'expired' : 'draft',
        vacancy_verified_at: ok ? new Date(now).toISOString() : null,
        vacancy_retry_at: expired ? null : new Date(now + (ok ? 72 : 24) * 3600000).toISOString(),
      }).eq('id', row.id).eq('status', row.status).eq('updated_at', row.updated_at).select('id,status');
      if (update.error) throw update.error;
      if (row.status === 'draft' && update.data?.[0]?.status === 'published') recovered++;
      if (update.data?.[0]?.status === 'draft') unresolved++;
    }
  }
  return { ...summary, recovered, unresolved };
}
