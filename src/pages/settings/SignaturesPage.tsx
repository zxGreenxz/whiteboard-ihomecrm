import { FileSignature } from 'lucide-react';
import MainLayout from "@/components/layout/MainLayout";
import { SignatureEditor } from './SignatureEditor';

const SignaturesPage = () => {


  return (
    <MainLayout>
      <div className="container mx-auto max-md:p-0 md:p-6 max-w-4xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="h-10 w-10 rounded-lg bg-indigo-100 hidden md:flex items-center justify-center">
            <FileSignature className="h-5 w-5 text-indigo-600" />
          </div>
          <div>
            <h1 className="max-md:sr-only text-2xl font-bold">Mẫu chữ ký</h1>
            <p className="text-sm text-muted-foreground">
              Tạo ảnh chữ ký để chèn vào mẫu tài liệu.
            </p>
          </div>
        </div>

        <SignatureEditor />
      </div>
    </MainLayout>
  );
};

export default SignaturesPage;
