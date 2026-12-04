/**
 * Contagem REAL e anónima de visitas.
 *
 * Regras:
 * - Não guarda nomes, e-mails, IPs nem qualquer dado pessoal.
 * - Cada visitante tem apenas um identificador aleatório local (localStorage).
 * - Um visitante só é contado UMA VEZ por dia (o efeito do App.tsx dispara a
 *   cada mudança de rota, mas o `visitor_days` impede duplicados no mesmo dia).
 * - Contagem "today" usa a data real do servidor em UTC.
 */
import { desc, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { pageViews, visitorDays } from '../db/schema.ts';

function currentDay(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Um visitante só conta 1 vez por dia. */
export async function registerView(visitorId: string): Promise<{ counted: boolean }> {
  const day = currentDay();
  const vid = String(visitorId || '').trim().slice(0, 64);

  // Sem identificador válido não contamos (evita "visitas" falsas).
  if (!vid || vid === 'anon' || vid === 'null' || vid === 'undefined') {
    return { counted: false };
  }

  const key = `${day}:${vid}`;
  const inserted = await db
    .insert(visitorDays)
    .values({ key, visitorId: vid, day })
    .onConflictDoNothing()
    .returning({ key: visitorDays.key });

  const isFirstVisitToday = inserted.length > 0;

  if (isFirstVisitToday) {
    await db
      .insert(pageViews)
      .values({ day, totalViews: 1, uniqueVisitors: 1 })
      .onConflictDoUpdate({
        target: pageViews.day,
        set: {
          totalViews: sql`${pageViews.totalViews} + 1`,
          uniqueVisitors: sql`${pageViews.uniqueVisitors} + 1`,
        },
      });
  }

  return { counted: isFirstVisitToday };
}

export async function getAnalytics(days = 30) {
  const rows = await db
    .select()
    .from(pageViews)
    .orderBy(desc(pageViews.day))
    .limit(Math.min(Math.max(days, 1), 365));

  const totalViews = rows.reduce((sum, r) => sum + r.totalViews, 0);
  const uniqueVisitors = rows.reduce((sum, r) => sum + r.uniqueVisitors, 0);
  const today = rows.find((r) => r.day === currentDay()) || null;

  return {
    totalViews,
    uniqueVisitors,
    today: today
      ? { day: today.day, views: today.totalViews, unique: today.uniqueVisitors }
      : { day: currentDay(), views: 0, unique: 0 },
    daily: rows.map((r) => ({
      day: r.day,
      views: r.totalViews,
      unique: r.uniqueVisitors,
    })),
  };
}