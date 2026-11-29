// Fictional, clearly-simulated demo campaign: 14 creators covering every negotiation branch.
import type { ScriptedReply } from './services/scenario';

const names = [
  ['C001', 'Aarav Mehta (demo)', 'aarav.demo@example.test', 'skincare', 12000, 15000],
  ['C002', 'Bhavna Rao (demo)', 'bhavna.demo@example.test', 'beauty', 10000, 14000],
  ['C003', 'Chirag Shah (demo)', 'chirag.demo@example.test', 'lifestyle', 9000, 11000],
  ['C004', 'Diya Kapoor (demo)', 'diya.demo@example.test', 'wellness', 15000, 18000],
  ['C005', 'Esha Nair (demo)', 'esha.demo@example.test', 'skincare', 8000, 10000],
  ['C006', 'Farhan Ali (demo)', 'farhan.demo@example.test', 'grooming', 11000, 13000],
  ['C007', 'Gauri Iyer (demo)', 'gauri.demo@example.test', 'beauty', 14000, 17000],
  ['C008', 'Harsh Vora (demo)', 'harsh.demo@example.test', 'fitness', 9500, 12000],
  ['C009', 'Ishita Das (demo)', 'ishita.demo@example.test', 'skincare', 13000, 16000],
  ['C010', 'Jay Patel (demo)', 'jay.demo@example.test', 'lifestyle', 7000, 9000],
  ['C011', 'Kiara Sen (demo)', 'kiara.demo@example.test', 'beauty', 12500, 15500],
  ['C012', 'Lakshay Jain (demo)', 'lakshay.demo@example.test', 'wellness', 10500, 13500],
  ['C013', 'Meera Pillai (demo)', 'meera.demo@example.test', 'skincare', 16000, 20000],
  ['C014', 'Nikhil Rao (demo)', 'nikhil.demo@example.test', 'grooming', 8500, 11000],
] as const;

export const DEMO_INPUT = {
  creators: names.map(([creator_id, name, email, niche, standard_fee, max_fee]) => ({ creator_id, name, email, niche, standard_fee, max_fee })),
  invitations: names.map(([creator_id], i) => ({
    invite_id: `INV-${String(i + 1).padStart(3, '0')}`, creator_id, campaign: 'Glow Serum Launch (DEMO)',
    deliverables: '1 Instagram Reel + 2 Stories', post_deadline: '2027-01-31', manager_email: 'manager.demo@example.test',
  })),
};

export const DEMO_REPLIES: ScriptedReply[] = [
  { invite_id: 'INV-001', body: 'Hi! I accept the offer, happy to proceed.' },                                  // immediate acceptance
  { invite_id: 'INV-002', body: 'Thanks! My rate for this would be ₹13,000.' },                                  // counter within budget
  { invite_id: 'INV-003', body: 'I usually charge ₹16,000 for a reel.' },                                        // above budget -> counter at max
  { invite_id: 'INV-003', body: 'That works, I accept ₹11,000.' },                                               //   ...accepts max
  { invite_id: 'INV-004', body: 'Not interested this time, thanks.' },                                          // rejection
  { invite_id: 'INV-005', body: 'Sounds great, let us connect sometime!' },                                      // unclear
  { invite_id: 'INV-005', phase: 'after_reminder', body: 'Maybe, will think about it.' },                       //   still unclear -> decline
  { invite_id: 'INV-006', body: 'I can do it, but I would need exclusivity for 3 months.' },                    // exclusivity
  { invite_id: 'INV-007', body: 'Sure at ₹17,000 plus paid ad usage rights for 6 months.' },                    // paid ad usage
  { invite_id: 'INV-008', body: 'Please do not email me again. Unsubscribe.' },                                  // opt-out
  { invite_id: 'INV-009', body: 'My fee is ₹25,000.' },                                                         // above budget
  { invite_id: 'INV-009', body: 'No, I need at least ₹22,000.' },                                               //   rejects counter -> declined
  { invite_id: 'INV-010', body: 'I can do it for ₹6,500.' },                                                    // below standard -> locked in
  // INV-011..014: no response (reminder then NO RESPONSE); INV-014 answers after reminder
  { invite_id: 'INV-014', phase: 'after_reminder', body: 'Yes, deal. Count me in.' },
];
