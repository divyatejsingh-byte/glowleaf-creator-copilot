import { FINAL_STATUSES, type InvitationStatus } from '../types';

const AWAITING: InvitationStatus[] = ['INVITED', 'AWAITING_REPLY', 'NEGOTIATING', 'AWAITING_FEE_CONFIRMATION', 'AWAITING_CLARIFICATION', 'REMINDER_SENT'];
const OUTCOMES: InvitationStatus[] = [
  'CONFIRMED', 'DECLINED', 'OPT_OUT', 'ESCALATION_PENDING', 'NEGOTIATING', 'AWAITING_CLARIFICATION',
  'REMINDER_SENT', 'NO_RESPONSE', 'PAUSED', 'AWAITING_REPLY', 'AWAITING_FEE_CONFIRMATION',
];

const T: Record<InvitationStatus, InvitationStatus[]> = {
  CREATED: ['VALIDATING', 'VALIDATION_FAILED', 'READY'],
  VALIDATING: ['VALIDATION_FAILED', 'READY'],
  VALIDATION_FAILED: [],
  READY: ['INVITED', 'PAUSED', 'DECLINED', 'OPT_OUT'],
  INVITED: ['AWAITING_REPLY', ...OUTCOMES],
  AWAITING_REPLY: OUTCOMES,
  NEGOTIATING: OUTCOMES,
  AWAITING_FEE_CONFIRMATION: OUTCOMES,
  AWAITING_CLARIFICATION: OUTCOMES,
  REMINDER_SENT: OUTCOMES,
  PAUSED: [...AWAITING, 'ESCALATION_PENDING', 'DECLINED', 'OPT_OUT'],
  ESCALATION_PENDING: ['CONFIRMED', 'DECLINED', 'ESCALATED', 'OPT_OUT', 'AWAITING_REPLY'],
  CONFIRMED: [], DECLINED: [], NO_RESPONSE: [], ESCALATED: [], OPT_OUT: [],
};

export const isFinal = (s: InvitationStatus) => (FINAL_STATUSES as readonly string[]).includes(s);
export const canTransition = (from: InvitationStatus, to: InvitationStatus) => from === to || T[from].includes(to);

export class InvalidTransitionError extends Error {
  constructor(public from: InvitationStatus, public to: InvitationStatus) {
    super(`Illegal status transition ${from} -> ${to}`);
  }
}
export function assertTransition(from: InvitationStatus, to: InvitationStatus) {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
}
