// The gift site's functions: the same context as the builder (reading the builder's database), no providers needed.
import { productionSql } from './db.mjs';
import { createContext } from './context.mjs';
import { createGiftApp } from './gift-app.mjs';

let app;
export async function giftHandle(request) {
  app ??= createGiftApp(createContext({ env: { ...process.env, PROVIDER: 'fake' }, sql: productionSql() }));
  const response = await app(request);
  return response || new Response('Not found', { status: 404 });
}
