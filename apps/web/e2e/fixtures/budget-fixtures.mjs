export function syntheticBudgetMonth(month, category, budgetedMinor) {
  return {
    month, currency: 'EUR',
    totals: { totalBudgetedMinor: budgetedMinor, totalSpentMinor: 25000, totalBalanceMinor: budgetedMinor - 25000, totalIncomeMinor: 425000, incomeAvailableMinor: 425000, toBudgetMinor: 10000 },
    presentation: { budgetMode: 'tracking', assignedMinor: budgetedMinor, netSpentMinor: 25000 },
    categories: [{ categoryId: category.id, categoryName: category.name, groupId: 'synthetic-group', groupName: 'Gastos sintéticos', isIncome: false, isExpenseConfirmed: true, hidden: false, budgetedMinor, spentMinor: 25000, netSpentMinor: 25000, netPercentUsed: budgetedMinor > 0 ? Number(2_500_000n / BigInt(budgetedMinor)) + Number(2_500_000n % BigInt(budgetedMinor)) / budgetedMinor : null, availableMinor: budgetedMinor - 25000, percentUsed: budgetedMinor > 0 ? 50 : null, carryover: false, state: budgetedMinor === 0 ? 'zero' : 'budgeted' }],
    notes: ['Presupuesto sintético.'],
  };
}
