import { buildIssueOverview } from './server.mjs';

export async function run(ctx) {
  const args = ctx.args || [];
  const asJson = args.includes('--json');
  const key = args.find((a) => !a.startsWith('-'));

  if (!key || args.includes('--help') || args.includes('-h')) {
    console.log(`
Eddy Jira × GitHub CLI (Plugin: jira-github-bridge — depends on "jira")

Usage:
  eddy jira-gh <JIRA-KEY> [--json]

Displays:
  - Local & remote Git branches matching <JIRA-KEY>
  - Every Sub-Jira and its associated branches & PRs
  - Pending GitHub Pull Requests (open / draft / review decision)
  - Exact merge count & merge commits referencing this Jira
`);
    return 0;
  }

  const ov = await buildIssueOverview(ctx, key);
  if (asJson) {
    console.log(JSON.stringify(ov, null, 2));
    return 0;
  }

  console.log(`\n${ov.key} — ${ov.summary} [${ov.status}]`);
  if (ov.repo) console.log(`  Repo         : ${ov.repo.slug} (${ov.githubSource})`);
  console.log(`  Branches     : ${ov.mainBranches.length}`);
  console.log(`  Pending PRs  : ${ov.pendingPrs.length}`);
  console.log(`  Total Merges : ${ov.mergeCount}`);
  console.log(`  Sub-Jiras    : ${ov.subtaskLinks.length}`);

  if (ov.mainBranches.length > 0) {
    console.log('\nBranches:');
    for (const b of ov.mainBranches) {
      const tags = [];
      if (b.hasLocal ?? !b.isRemote) tags.push('local');
      if (b.hasRemote ?? b.isRemote) tags.push('remote');
      if (b.isCurrent) tags.push('current');
      console.log(`  - ${b.shortName || b.name} (${tags.join(', ')}) [${b.shortHash}]`);
    }
  }
  if (ov.subtaskLinks.length > 0) {
    console.log('\nSub-Jiras:');
    for (const st of ov.subtaskLinks) {
      console.log(`  - ${st.key} [${st.status}] ${st.summary} -> branches: ${st.branches.map((b) => b.name).join(', ') || '(none)'}`);
    }
  }
  if (ov.pendingPrs.length > 0) {
    console.log('\nPending Pull Requests:');
    for (const pr of ov.pendingPrs) {
      console.log(`  - #${pr.number} [${pr.isDraft ? 'DRAFT' : 'OPEN'}] ${pr.title} (${pr.baseRefName} <- ${pr.headRefName}) ${pr.url}`);
    }
  }
  if (ov.githubWarning) {
    console.log(`\nNote: ${ov.githubWarning}`);
  }
  console.log('');
  return 0;
}
