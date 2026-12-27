import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';

export function BackToLoginLink() {
  return (
    <Button asChild variant="ghost" className="w-full">
      <Link to="/login">
        <ArrowLeft className="h-4 w-4 mr-2" />
        Quay lại đăng nhập
      </Link>
    </Button>
  );
}
