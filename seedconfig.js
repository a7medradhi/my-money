// Starting configuration taken from Monthly_Budget_Tracker.xlsx and Credit_Card_Tracker.xlsx
export const SEED_SETTINGS = {
  salaryDay: 25, subsidyDay: 15, firstPeriod: '2026-10', trackStart: '2026-11-25',
  dailyOpening: 0, hangOpening: 0, schema: 2,
  hangSplitFrom: '2026-12-24', // hangouts tracked separately from the Dec 2026 salary
  hangoutDays: [{ from: '2026-11-25', wd: 5 }, { from: '2026-12-10', wd: 4 }],
  card: {
    limit: 500, dueDay: 30,
    categories: ['Needs', 'Hangouts', 'Emergencies', 'Shopping', 'Barber', 'Fuel', 'Bills', 'Gym', 'Others'].map(name => ({ name, cap: null }))
  },
  liabilities: [
    { id: 'iphone', name: 'iPhone 18 Pro Max (on credit card)', total: 298.99, onCard: true, auto: false, start: '2026-10' },
    { id: 'bayan', name: 'Loan from Bayan', total: 220, installments: 8, onCard: false, auto: true, start: '2026-10' }
  ],
  viewers: []
};
const base = [
  ['fixed', 'Fixed financing', 'Living costs', 138.4], ['groc', 'Groceries', 'Living costs', 85.23], ['fuel', 'Fuel', 'Living costs', 42],
  ['wash', 'Car wash', 'Living costs', 5], ['mobile', 'Mobile bill', 'Living costs', 8.5], ['barber', 'Barber', 'Living costs', 28], ['gym', 'Gym', 'Living costs', 60],
  ['daily', 'My daily spending + hangouts', 'Spending', 147, 'daily'], ['bdaily', "Bayan's daily spending", 'Spending', 60], ['forme', 'For me', 'Spending', 29.5],
  ['forbayan', 'For Bayan', 'Spending', 12.5], ['friends', 'Hangout (friends)', 'Spending', 10], ['travel', 'Travel', 'Spending', 76.77],
  ['bayanloan', 'Bayan loan', 'Savings & debts', 27.5, 'loan'], ['card', 'Credit card', 'Savings & debts', 1.68]
].map(([id, name, group, amount, type]) => ({ id, name, group, amount, type: type || 'normal', ...(type === 'loan' ? { liab: 'bayan' } : {}) }));
export const SEED_PLANS = {
  versions: [
    { from: '2026-10', salary: 736, subsidy: 75, dailyRate: 2.5, lines: [...base,
      { id: 'emerg', name: 'Emergencies', group: 'Savings & debts', amount: 30, type: 'normal', subsidyFixed: 30 },
      { id: 'annual', name: 'Annual expenses saving', group: 'Savings & debts', amount: 48.92, type: 'normal', subsidyFixed: 45 }] },
    { from: '2026-12', salary: 736, subsidy: 75, dailyRate: 2.5, lines: base }
  ]
};
// Goals start with the Dec 2026 salary; opening = what the Excel fund holds before that salary.
export const SEED_GOALS = [
  { kind: 'goal', order: 0, name: 'Emergency fund', mode: 'fixed', monthly: 30, startPeriod: '2026-12', opening: 60, note: 'Used to pay the iPhone on the card' },
  { kind: 'goal', order: 1, name: 'Car insurance (May)', mode: 'target', target: 187, due: '2027-05-31', repeat: true, autoCash: true, startPeriod: '2026-12', opening: 97.84 },
  { kind: 'goal', order: 2, name: 'Car insurance (Aug)', mode: 'target', target: 200, due: '2027-08-31', repeat: true, autoCash: true, startPeriod: '2026-12', opening: 0 },
  { kind: 'goal', order: 3, name: "Bayan's birthday", mode: 'target', target: 200, due: '2027-10-20', repeat: true, autoCash: true, startPeriod: '2026-12', opening: 0 }
];
