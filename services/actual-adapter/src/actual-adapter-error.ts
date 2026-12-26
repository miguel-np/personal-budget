import { BudgetRepositoryError, type BudgetRepositoryErrorCode } from '@personal-budget/finance-core';

export class ActualAdapterError extends BudgetRepositoryError {
  public constructor(code: BudgetRepositoryErrorCode, message: string) {
    super(code, message);
    this.name = 'ActualAdapterError';
  }
}
