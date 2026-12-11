import fs from 'node:fs';
import path from 'node:path';

const README_PATH = process.env.README_PATH || path.resolve('README.md');
const CAREER_MEDIAN = 673; // GitClear 878,592 developer-year study
const START_MARKER = '<!-- METRICS:START -->';
const END_MARKER = '<!-- METRICS:END -->';
const GRAPHQL_URL = 'https://api.github.com/graphql';

function buildQuery(startYear, endYear) {
  const yearBlocks = [];
  for (let y = startYear; y <= endYear; y++) {
    yearBlocks.push(`
    y${y}: contributionsCollection(from: "${y}-01-01T00:00:00Z", to: "${y}-12-31T23:59:59Z") {
      restrictedContributionsCount
      contributionCalendar {
        totalContributions
        weeks {
          contributionDays {
            contributionCount
            date
          }
        }
      }
    }`);
  }

  return `query {
  viewer {
    login
    createdAt
    organizations { totalCount }
    ownedRepos: repositories(ownerAffiliations: OWNER) { totalCount }
    collabRepos: repositories(ownerAffiliations: [COLLABORATOR, ORGANIZATION_MEMBER]) { totalCount }
    ${yearBlocks.join('\n')}
  }
}`;
}

async function fetchViewerData(token, startYear, endYear) {
  const res = await fetch(GRAPHQL_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'profile-metrics-updater',
    },
    body: JSON.stringify({ query: buildQuery(startYear, endYear) }),
  });

  if (!res.ok) {
    throw new Error(`GitHub GraphQL error: ${res.status} ${res.statusText}`);
  }

  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`GraphQL errors: ${JSON.stringify(json.errors)}`);
  }
  return json.data.viewer;
}

function floorTo(n, step) {
  return Math.floor(n / step) * step;
}

function roundTo(n, step) {
  return Math.round(n / step) * step;
}

function fmt(n) {
  return n.toLocaleString('en-US');
}

function computeMetrics(viewer, startYear, endYear, now = new Date()) {
  const yearly = [];
  const activeDateSet = new Set();
  let totalContributions = 0;
  let totalRestricted = 0;

  for (let y = startYear; y <= endYear; y++) {
    const col = viewer[`y${y}`];
    if (!col) continue;
    const total = col.contributionCalendar.totalContributions;
    totalContributions += total;
    totalRestricted += col.restrictedContributionsCount || 0;
    yearly.push({ year: y, total });

    for (const week of col.contributionCalendar.weeks) {
      for (const day of week.contributionDays) {
        if (day.contributionCount > 0) {
          activeDateSet.add(day.date);
        }
      }
    }
  }

  // Elapsed years since first full year (Jan 1, 2021) so Jan 1 doesn't cause an artificial dip
  const firstFullYear = startYear + 1;
  const fullYearContribs = yearly
    .filter((entry) => entry.year >= firstFullYear)
    .reduce((sum, entry) => sum + entry.total, 0);
  const msPerYear = 365.25 * 24 * 60 * 60 * 1000;
  const elapsedYears = Math.max(
    1,
    (now.getTime() - Date.UTC(firstFullYear, 0, 1)) / msPerYear
  );
  const rawAnnualAvg = fullYearContribs / elapsedYears;
  const annualAvg = roundTo(rawAnnualAvg, 10);
  const avgPctAbove = Math.round(((rawAnnualAvg - CAREER_MEDIAN) / CAREER_MEDIAN) * 100);

  const peakYear = Math.max(...yearly.map((entry) => entry.total));
  const peakPctAbove = Math.round(((peakYear - CAREER_MEDIAN) / CAREER_MEDIAN) * 100);

  // Consecutive years above median (skip current year if still early & not yet above median)
  const sortedDesc = [...yearly].sort((a, b) => b.year - a.year);
  let streakYears = [];
  for (const entry of sortedDesc) {
    if (entry.year === endYear && entry.total <= CAREER_MEDIAN) {
      continue;
    }
    if (entry.total > CAREER_MEDIAN) {
      streakYears.push(entry);
    } else {
      break;
    }
  }

  const minStreakPct = streakYears.length
    ? Math.round(((Math.min(...streakYears.map((e) => e.total)) - CAREER_MEDIAN) / CAREER_MEDIAN) * 100)
    : 0;
  const maxStreakPct = streakYears.length
    ? Math.round(((Math.max(...streakYears.map((e) => e.total)) - CAREER_MEDIAN) / CAREER_MEDIAN) * 100)
    : 0;

  const activeDays = activeDateSet.size;
  const privatePct = totalContributions > 0
    ? Math.round((totalRestricted / totalContributions) * 100)
    : 0;

  const totalRepos = (viewer.ownedRepos?.totalCount || 0) + (viewer.collabRepos?.totalCount || 0);
  const totalOrgs = viewer.organizations?.totalCount || 0;
  const completedFullYears = Math.round(elapsedYears);

  const monthLabel = now.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const dateRange = `Dec ${startYear} – ${monthLabel} ${now.getUTCFullYear()}`;

  return {
    totalContributions,
    totalDisplay: `${fmt(floorTo(totalContributions, 100))}+`,
    annualAvgDisplay: `~${fmt(annualAvg)}`,
    avgPctAbove,
    peakPctAbove,
    activeDaysDisplay: `${fmt(floorTo(activeDays, 10))}+`,
    privatePct,
    streakCount: streakYears.length,
    minStreakPct,
    maxStreakPct,
    reposDisplay: `${fmt(floorTo(totalRepos, 10))}+`,
    totalOrgs,
    completedFullYears,
    dateRange,
  };
}

function renderSection(m) {
  return `${START_MARKER}
<div id="engineering-track-record">
  <h2>:bar_chart: | Engineering Track Record</h2>

  </br>

  <table align="center">
    <tr>
      <td align="center"><strong>${m.totalDisplay}</strong><br /><sub>GitHub Contributions</sub></td>
      <td align="center"><strong>+${m.avgPctAbove}%</strong><br /><sub>vs. Career Dev Median*</sub></td>
      <td align="center"><strong>+${m.peakPctAbove}%</strong><br /><sub>Peak Year vs. Median*</sub></td>
      <td align="center"><strong>${m.activeDaysDisplay}</strong><br /><sub>Active Coding Days</sub></td>
      <td align="center"><strong>${m.privatePct}%</strong><br /><sub>Private / Production</sub></td>
    </tr>
  </table>

  </br>

  <ul>
    <li>
      📈 | Averaging <strong>${m.annualAvgDisplay} contributions/year</strong> over ${m.completedFullYears} years — <strong>+${m.avgPctAbove}% above</strong> the career developer median*.
    </li>
    <li>
      🔥 | <strong>${m.streakCount} consecutive years</strong> delivering <strong>+${m.minStreakPct}% to +${m.maxStreakPct}%</strong> above the industry median.
    </li>
    <li>
      🏢 | <strong>${m.privatePct}% of my work</strong> lives in private production repos across <strong>${m.reposDisplay} repositories &amp; ${m.totalOrgs} organizations</strong>.
    </li>
    <li>
      🛠️ | End-to-end full-stack delivery: TypeScript, Vue/Nuxt, React/Next.js, Node.js, AWS &amp; GCP.
    </li>
  </ul>

  </br>

  <p align="center">
    <sub>
      *Includes private &amp; org GitHub contributions (${m.dateRange}). Benchmarked against the ~${CAREER_MEDIAN}/yr career developer median from <a href="https://www.gitclear.com/research_studies/git_commit_count_percentiles_annual_days_active_from_largest_data_set" target="_blank">GitClear's 878k dev-year study</a>.
    </sub>
  </p>
</div>
${END_MARKER}`;
}

async function main() {
  const startYear = 2020;
  const now = new Date();
  const endYear = now.getUTCFullYear();
  const mockPath = process.env.MOCK_DATA_PATH;

  let viewer;
  if (mockPath) {
    viewer = JSON.parse(fs.readFileSync(mockPath, 'utf8')).data.viewer;
  } else {
    const token = process.env.METRICS_TOKEN || process.env.GH_TOKEN;
    if (!token) {
      throw new Error(
        'Missing METRICS_TOKEN (Personal Access Token with read:user & repo scopes for private contributions).'
      );
    }
    viewer = await fetchViewerData(token, startYear, endYear);
  }

  const metrics = computeMetrics(viewer, startYear, endYear, now);

  // Safety guard: refuse to overwrite README if token couldn't read private history
  if (metrics.totalContributions < 1000 && !process.argv.includes('--force')) {
    throw new Error(
      `Refusing to update: fetched only ${metrics.totalContributions} contributions (check that METRICS_TOKEN has private contribution access).`
    );
  }

  const readme = fs.readFileSync(README_PATH, 'utf8');
  const pattern = new RegExp(`${START_MARKER}[\\s\\S]*?${END_MARKER}`);
  if (!pattern.test(readme)) {
    throw new Error(`Could not find ${START_MARKER} ... ${END_MARKER} markers in ${README_PATH}`);
  }

  const updated = readme.replace(pattern, renderSection(metrics));
  if (updated === readme) {
    console.log('README.md metrics are already up to date.');
    return;
  }

  if (process.argv.includes('--dry-run')) {
    console.log('Computed metrics:', metrics);
    return;
  }

  fs.writeFileSync(README_PATH, updated, 'utf8');
  console.log('Updated README.md with latest metrics:', metrics);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
