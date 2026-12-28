export interface SerialUatDetail {
  fixtureKey: string;
  description: string;
  quantity: number;
  unit: string;
  unitPriceSatang: number;
  lineTotalSatang: number;
}

export interface SerialUatExpense {
  role: string;
  fixtureKey: string;
  transactionDate: string;
  description: string;
  amountSatang: number;
  paymentKey: string;
  sourceWallet: string;
  category: string;
  details: SerialUatDetail[];
}

export const serialUatNamespace: string;
export function serialUatDigest(value: unknown): Promise<string>;
export function buildSerialUatFixture(input: { caseId: string; runId: string; month: string }): Promise<{
  planSha256: string;
  plan: { expenses: SerialUatExpense[] };
}>;
