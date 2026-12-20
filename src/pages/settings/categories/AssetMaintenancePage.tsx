import { Navigate } from "react-router-dom";

export default function AssetMaintenancePage() {
  return <Navigate to="/assets?tab=maintenance" replace />;
}
