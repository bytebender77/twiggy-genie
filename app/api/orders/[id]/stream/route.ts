import { setTimeout as sleep } from 'node:timers/promises';
import { trackOrder, type Order } from '@/lib/core/orders';
import { sse, userRoute } from '@/lib/http';

export const maxDuration = 60;

/** Pushes the order whenever its status changes. The browser reconnects when a stream ends. */
export const GET = userRoute(async ({ db, req, user, params }) => {
  let order: Order = await trackOrder(db, user, params.id);
  return sse((async function* () {
    yield order;
    const stopAt = Date.now() + 50_000;
    while (!req.signal.aborted && Date.now() < stopAt && !['DELIVERED', 'CANCELLED'].includes(order.status)) {
      await sleep(2000);
      const next = await trackOrder(db, user, params.id);
      if (next.status !== order.status || next.minutes_left !== order.minutes_left) yield next;
      order = next;
    }
  })());
});
