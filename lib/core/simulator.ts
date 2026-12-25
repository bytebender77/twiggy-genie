/**
 * Order-status simulator. Status is computed from the time since the order was placed,
 * so there is no background worker to crash and every reader sees the same answer.
 * A delivery is compressed into SIM_SECONDS of real time.
 */
export const SIM_SECONDS = Number(process.env.SIM_SECONDS ?? 180);

export const STAGES = [
  { status: 'PLACED', at: 0 },
  { status: 'ACCEPTED', at: 0.15 },
  { status: 'PREPARING', at: 0.35 },
  { status: 'OUT_FOR_DELIVERY', at: 0.65 },
  { status: 'DELIVERED', at: 1 },
] as const;

export type OrderStatus = (typeof STAGES)[number]['status'] | 'CANCELLED';

export function statusAt(placedAt: Date, cancelledAt: Date | null, now = new Date()): OrderStatus {
  if (cancelledAt) return 'CANCELLED';
  const progress = (now.getTime() - placedAt.getTime()) / 1000 / SIM_SECONDS;
  return STAGES.findLast((s) => progress >= s.at)?.status ?? 'PLACED';
}

/** Minutes left on the promised ETA, scaled to the simulator's clock. */
export function minutesLeft(placedAt: Date, etaMinutes: number, now = new Date()): number {
  const progress = (now.getTime() - placedAt.getTime()) / 1000 / SIM_SECONDS;
  return Math.max(0, Math.ceil(etaMinutes * (1 - progress)));
}

export const canCancel = (status: OrderStatus): boolean => status === 'PLACED' || status === 'ACCEPTED';
