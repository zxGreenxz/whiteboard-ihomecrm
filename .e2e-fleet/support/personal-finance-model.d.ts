// Only the demo exports consumed by personal-finance-product.spec.ts.
declare module "*/public/demos/personal-finance/model.js" {
  type Flow = "expense" | "income";
  export function seed(): {
    version: 1;
    wallets: { id: string; name: string; emoji: string; opening: number }[];
    categories: { id: string; name: string; emoji: string; color: string; type: Flow }[];
    transactions: {
      id: string;
      date: string;
      type: Flow;
      amount: number;
      category: string;
      note: string;
      wallet: string;
    }[];
    budgets: { id: string; category: string; amount: number }[];
    monthlyLimit: number;
    goals: { id: string; name: string; emoji: string; target: number; saved: number }[];
  };
  export function balance(state: ReturnType<typeof seed>, walletId: string): number;
}
