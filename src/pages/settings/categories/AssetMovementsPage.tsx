import { Navigate } from "react-router-dom";

export default function AssetMovementsPage() {
  return <Navigate to="/assets?tab=movements" replace />;
}
