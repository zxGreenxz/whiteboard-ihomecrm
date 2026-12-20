import { Navigate } from "react-router-dom";

export default function BankAccountsPage() {
  return <Navigate to="/finance/cashbooks?tab=ngan-hang" replace />;
}
