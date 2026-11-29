import { formatMajor } from '../money';
import type { Campaign, Creator, Invitation } from '../types';

const SIG = '\n\nWarm regards,\nGlowleaf Creator Team';
const fee = (c: Campaign, minor: number) => `${c.currency === 'INR' ? '₹' : c.currency + ' '}${formatMajor(minor)}`;
export const subjectFor = (inv: Invitation, suffix: string) => `[${inv.invite_external_id}] ${suffix}`;

export interface Ctx { campaign: Campaign; creator: Creator; invitation: Invitation }

export const templates = {
  invitation: ({ campaign, creator, invitation }: Ctx) => ({
    subject: subjectFor(invitation, 'Glowleaf Creator Collaboration'),
    body: `Hi ${creator.name},\n\nWe love your ${creator.niche ?? 'content'} and would like to invite you to collaborate on Glowleaf's "${campaign.campaign_name}" (${campaign.product}).\n\nDeliverables: ${invitation.deliverables}\nPosting deadline: ${invitation.posting_deadline}\nCollaboration fee: ${fee(campaign, invitation.offered_fee)}\n\nIf this works for you, just reply to confirm. If you'd like to propose a different fee, tell us the exact amount.${SIG}`,
  }),
  reminder: ({ campaign, creator, invitation }: Ctx) => ({
    subject: subjectFor(invitation, 'Reminder: Glowleaf Creator Collaboration'),
    body: `Hi ${creator.name},\n\nA quick nudge about our invitation to collaborate on "${campaign.campaign_name}" at ${fee(campaign, invitation.offered_fee)}. We'd love to hear from you, even a short yes or no helps.${SIG}`,
  }),
  confirmation: ({ campaign, creator, invitation }: Ctx, agreed: number) => ({
    subject: subjectFor(invitation, 'Confirmed: Glowleaf Creator Collaboration'),
    body: `Hi ${creator.name},\n\nWonderful, it's confirmed! Your agreed collaboration fee for "${campaign.campaign_name}" is ${fee(campaign, agreed)}.\n\nDeliverables: ${invitation.deliverables}\nPosting deadline: ${invitation.posting_deadline}\n\nWe'll be in touch with next steps.${SIG}`,
  }),
  counteroffer: ({ campaign, creator, invitation }: Ctx, offer: number) => ({
    subject: subjectFor(invitation, 'Re: Glowleaf Creator Collaboration'),
    body: `Hi ${creator.name},\n\nThanks for sharing your rate. The most we can offer for "${campaign.campaign_name}" is ${fee(campaign, offer)}. This is our final offer. Reply "accepted" if that works for you.${SIG}`,
  }),
  clarification: ({ creator, invitation, campaign }: Ctx) => ({
    subject: subjectFor(invitation, 'Re: Glowleaf Creator Collaboration'),
    body: `Hi ${creator.name},\n\nThanks for your reply! To make sure we get this right, could you confirm in one line whether you accept the collaboration at ${fee(campaign, invitation.offered_fee)}, or share the exact fee you'd like to propose?${SIG}`,
  }),
  decline: ({ creator, invitation }: Ctx) => ({
    subject: subjectFor(invitation, 'Re: Glowleaf Creator Collaboration'),
    body: `Hi ${creator.name},\n\nThank you for your time and interest. We aren't able to move forward on this campaign, but we'd love to work with you in the future.${SIG}`,
  }),
  managerEscalation: ({ campaign, creator, invitation }: Ctx, reason: string, excerpt: string) => ({
    subject: `ESCALATION [${invitation.invite_external_id}]`,
    body: `Creator ${creator.name} <${creator.email}> (${invitation.invite_external_id}, "${campaign.campaign_name}") needs a manager decision.\n\nReason: ${reason}\n\nCreator's message:\n"""\n${excerpt.slice(0, 1500)}\n"""\n\nCurrent offer: ${fee(campaign, invitation.offered_fee)}. No terms have been accepted or rejected. Resolve this escalation in the Glowleaf dashboard (APPROVE / REJECT / HANDLE_MANUALLY).`,
  }),
  validationFailure: (errors: string[]) => ({
    subject: 'Creator outreach validation failed',
    body: `Your campaign file could not be processed and NO creator has been contacted. Please fix the following and re-upload:\n\n${errors.map((e) => `- ${e}`).join('\n')}`,
  }),
};
