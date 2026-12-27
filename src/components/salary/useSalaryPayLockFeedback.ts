import { useState } from 'react';
import type { SalaryPayOne } from '@/hooks/useSalaryPayment';
import { SalaryLockRejectedBeforePay } from '@/lib/salaryPayAndLock';

export function useSalaryPayLockFeedback(onPay: (payment: SalaryPayOne) => Promise<unknown>) {
  const [lockRejected, setLockRejected] = useState(false);
  const pay = async (payment: SalaryPayOne) => {
    try {
      const receipt = await onPay(payment);
      setLockRejected(false);
      return receipt;
    } catch (error) {
      if (!payment.withoutLock) setLockRejected(error instanceof SalaryLockRejectedBeforePay);
      throw error;
    }
  };
  return { lockRejected, pay };
}
