const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const SALES_HEAD = 'sales-head@leaddesk.example';

const DAY_MS = 24 * 60 * 60 * 1000;

export function indiaDay(now, offsetDays = 0) {
  const local = new Date(now.getTime() + IST_OFFSET_MS + offsetDays * DAY_MS);
  const ymd = local.toISOString().slice(0, 10);
  const start = new Date(`${ymd}T00:00:00+05:30`);
  return { ymd, start, end: new Date(start.getTime() + DAY_MS) };
}

export function digestWindow(now = new Date()) {
  return indiaDay(now, -1);
}

export async function runDigest(db, mailer, now = new Date()) {
  const { ymd, start, end } = digestWindow(now);
  const leads = db
    .prepare('SELECT id, name, email, team, created_at FROM leads WHERE created_at >= ? AND created_at < ? ORDER BY created_at')
    .all(start.toISOString(), end.toISOString());

  const lines = leads.map((l) => `- ${l.name} (${l.email}), ${l.team}`);
  const body = leads.length ? `${leads.length} new leads on ${ymd}:\n${lines.join('\n')}` : `No new leads on ${ymd}.`;
  await mailer.send({ to: SALES_HEAD, subject: `Lead summary for ${ymd}`, body });

  return { date: ymd, count: leads.length, leads };
}
