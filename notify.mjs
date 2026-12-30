// Envía los avisos push de la app familiar. Lo ejecuta GitHub Actions cada pocos minutos.
import admin from 'firebase-admin';

const DB_URL = 'https://familia-20841-default-rtdb.firebaseio.com';
const TZ = 'America/Lima';          // zona horaria de la familia
const DAILY_HOURS = [6, 12, 18];    // horas (0-23) del aviso diario: cada 6 horas, sin molestar de madrugada
const APP_URL = 'https://familia-20841.web.app';

const NAMES = ['Jorge', 'Liliana', 'Dilan', 'Stefano', 'Adriano'];
// [nombre, horas de recarga]  -- mantener igual que la tabla de la app
const ACTS = [['Lavar los trastes', 4], ['Sacar la basura', 48], ['Salir a comprar el mercado', 12], ['Comprar comida de gato', 24],
  ['Hervir el agua', 3], ['Limpiar el segundo piso', 96], ['Limpiar el primer piso', 96], ['Limpiar el tercer piso', 96],
  ['Cocinar', 6], ['Gatos y la azotea', 120], ['Progreso', 72], ['Comprar leche', 24], ['Comprar el pan', 24], ['Familia externa', 72]];

admin.initializeApp({
  credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)),
  databaseURL: DB_URL,
});
const db = admin.database();

const now = Date.now();
const today = new Date().toLocaleDateString('en-CA', { timeZone: TZ }); // AAAA-MM-DD
const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }).format(new Date())) % 24;

const val = async (p) => (await db.ref(p).get()).val();
const entries = Object.entries((await val('entries')) || {}).map(([k, v]) => ({ k, ...v }));
const tokens = (await val('tokens')) || {};
const meta = (await val('meta')) || {};
const first = !meta.init; // primera ejecución: solo marca lo existente, sin avisar
const sent = meta.sent || {};
const recovered = meta.recovered || {};
const msgs = [];

// 1) Actividades diarias del día (si nadie abrió la app todavía)
let daily = (await val('daily/' + today)) || null;
if (!daily) {
  const idx = ACTS.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
  const obj = {}; NAMES.forEach((n, i) => (obj[n] = { a: idx[i] }));
  await db.ref('daily/' + today).transaction((c) => (c === null ? obj : undefined));
  daily = (await val('daily/' + today)) || obj;
}
// Cada persona recibe solo la suya, cada 6 horas, hasta que la cumpla
let dailySent = meta.dailySent || '';
const slot = DAILY_HOURS.filter((h) => hour >= h).pop();
const slotKey = `${today}-${slot}`;
const done = (n) => {
  const x = daily[n];
  const is = (e, u) => e.u === u || e.s === u; // cuenta también si se dividió con la persona
  return entries.some((e) => e.d === today && e.a === x.a && (is(e, n) || (x.w && is(e, x.w))));
};
if (slot !== undefined && dailySent !== slotKey) {
  for (const n of NAMES) {
    if (!first && daily[n] && !done(n)) msgs.push({ title: 'Tu actividad diaria', body: ACTS[daily[n].a][0], only: n });
  }
  dailySent = slotKey;
}

// 2) Alguien eligió una actividad
const newSent = {};
for (const e of entries) {
  newSent[e.k] = { u: e.u, a: e.a }; // se guarda quién y qué, para avisar si luego la quita
  if (!sent[e.k] && !first && ACTS[e.a]) msgs.push({ title: 'Calendario Familiar', body: `${e.u} eligió ${ACTS[e.a][0]}`, except: e.u });
}

// 2b) Alguien quitó una actividad (estaba antes y ya no está)
for (const [k, old] of Object.entries(sent)) {
  if (!newSent[k] && ACTS[old.a]) msgs.push({ title: 'Calendario Familiar', body: `${old.u} quitó ${ACTS[old.a][0]}`, except: old.u });
}

// 3) Una actividad terminó su recarga
const newRecovered = {};
ACTS.forEach((a, i) => {
  const last = entries.filter((e) => e.a === i).reduce((m, e) => (!m || e.t > m.t ? e : m), null);
  if (!last || now < last.t + a[1] * 3600000) return;
  newRecovered[last.k] = true;
  if (!recovered[last.k] && !first) msgs.push({ title: 'Calendario Familiar', body: `${a[0]} ya se puede volver a elegir` });
});

// Envío
async function send(m) {
  const list = [];
  for (const [u, ids] of Object.entries(tokens)) {
    if (m.except === u || (m.only && m.only !== u)) continue;
    for (const [id, v] of Object.entries(ids || {})) if (v && v.token) list.push({ u, id, token: v.token });
  }
  if (!list.length) return;
  const res = await admin.messaging().sendEachForMulticast({
    tokens: list.map((x) => x.token),
    notification: { title: m.title, body: m.body },
    webpush: { notification: { icon: `${APP_URL}/icon-192.png` }, fcmOptions: { link: APP_URL } },
  });
  res.responses.forEach((r, i) => {
    const code = (r.error && r.error.code) || '';
    if (!r.success && /not-registered|invalid-registration|invalid-argument/.test(code)) db.ref(`tokens/${list[i].u}/${list[i].id}`).remove();
  });
  console.log(`enviado "${m.body.split('\n')[0]}" a ${res.successCount}/${list.length}`);
}
for (const m of msgs) await send(m);

await db.ref('meta').set({ init: true, sent: newSent, recovered: newRecovered, dailySent });
console.log(`listo: ${msgs.length} aviso(s)${first ? ' (primera ejecución, solo se marcó lo existente)' : ''}`);
process.exit(0);
