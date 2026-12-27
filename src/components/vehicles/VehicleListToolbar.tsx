import { Plus, Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useMyBuildingScope } from '@/hooks/useMyBuildingScope';


interface VehicleListToolbarProps {
  onAdd: () => void;
  onPrint: () => void;
}

export default function VehicleListToolbar({
  onAdd,
  onPrint,
}: VehicleListToolbarProps) {
  const { hasAnyScope } = useMyBuildingScope('vehicles', 'create');
  return (
    <div className="flex items-center gap-2">
      {hasAnyScope && (
        <Button size="sm" onClick={onAdd} className="bg-green-600 hover:bg-green-700">
          <Plus className="h-4 w-4" /> Thêm phương tiện
        </Button>
      )}
      <Button size="sm" variant="outline" onClick={onPrint}>
        <Printer className="h-4 w-4" /> In danh sách
      </Button>
    </div>
  );
}
