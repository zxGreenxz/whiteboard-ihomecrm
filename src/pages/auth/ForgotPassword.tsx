import { focusFirstError } from '@/lib/asyncFormErrors';
import { useState } from 'react';
import { useForgotPassword } from '@/hooks/useAuth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Building2, Mail } from 'lucide-react';
import { BackToLoginLink } from './BackToLoginLink';

const askForHelp = 'Hãy nhờ chủ công ty hoặc quản trị hệ thống đặt lại mật khẩu. Nếu bạn là chủ công ty, hãy liên hệ quản trị hệ thống.';

const ForgotPassword = () => {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [submittedEmail, setSubmittedEmail] = useState('');
  const [requestFailed, setRequestFailed] = useState(false);

  const forgotPasswordMutation = useForgotPassword();

  const validateEmail = (address: string, validFormat: boolean) => {
    if (!address) {
      setError('Nhập email nhận hướng dẫn.');
      void focusFirstError({ email: 'required' });
      return false;
    }
    // useAuth tạo địa chỉ nội bộ cho tên đăng nhập và số điện thoại. Đó không phải hộp thư.
    if (!address.includes('@') || /@(?:phone|username)\.ihomecrm\.local$/i.test(address)) {
      setError('Tên đăng nhập và số điện thoại không nhận được thư đặt lại mật khẩu.');
      void focusFirstError({ email: 'invalid' });
      return false;
    }
    if (!validFormat || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setError('Nhập email đúng định dạng, ví dụ ten@congty.vn.');
      void focusFirstError({ email: 'invalid' });
      return false;
    }
    return true;
  };

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();

    const address = email.trim();
    if (forgotPasswordMutation.isPending || !validateEmail(address, e.currentTarget.checkValidity())) return;

    setRequestFailed(false);
    forgotPasswordMutation.mutate(
      { email: address },
      {
        onSuccess: () => setSubmittedEmail(address),
        onError: () => setRequestFailed(true),
      }
    );
  };

  const handleChange = (value: string) => {
    setEmail(value);
    if (error) setError('');
    if (requestFailed) setRequestFailed(false);
  };

  if (submittedEmail) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-indigo-100 p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="space-y-1">
            <div className="flex items-center justify-center mb-4">
              <div className="h-12 w-12 rounded-full bg-green-100 flex items-center justify-center">
                <Mail className="h-6 w-6 text-green-600" />
              </div>
            </div>
            <CardTitle className="text-2xl font-bold text-center">
              Kiểm tra email
            </CardTitle>
            <CardDescription className="text-center" role="status">
              Mở hộp thư của <strong className="break-all">{submittedEmail}</strong> và xem cả thư rác.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 text-sm text-blue-800">
              <p>Nếu nhận được thư, hãy mở liên kết đặt lại mật khẩu trong vòng 1 giờ.</p>
              <p className="mt-2"><strong>Chưa thấy thư?</strong> {askForHelp}</p>
            </div>
          </CardContent>
          <CardFooter className="flex flex-col space-y-2">
            <Button
              variant="outline"
              className="w-full"
              onClick={() => setSubmittedEmail('')}
            >
              Sửa địa chỉ email
            </Button>
            <BackToLoginLink />
          </CardFooter>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-indigo-100 p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="space-y-1">
          <div className="flex items-center justify-center mb-4">
            <div className="h-12 w-12 rounded-full bg-primary flex items-center justify-center">
              <Building2 className="h-6 w-6 text-white" />
            </div>
          </div>
          <CardTitle className="text-2xl font-bold text-center">
            Quên mật khẩu?
          </CardTitle>
        </CardHeader>
        <form onSubmit={handleSubmit} noValidate>
          <CardContent className="space-y-4">
            <div
              id="account-help"
              role={requestFailed ? 'alert' : undefined}
              className={`rounded-lg border p-3 text-sm ${requestFailed
                ? 'border-red-200 bg-red-50 text-red-900'
                : 'border-blue-200 bg-blue-50 text-blue-900'}`}
            >
              <p className="mb-1 font-semibold">
                {requestFailed ? 'Chưa gửi được yêu cầu qua email.' : 'Đăng nhập bằng tên hoặc số điện thoại?'}
              </p>
              <p>{askForHelp}</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="email">Email đăng nhập</Label>
              <Input
                id="email" name="email" aria-invalid={!!error}
                aria-describedby={error ? 'email-error account-help' : 'account-help'}
                disabled={forgotPasswordMutation.isPending}
                type="email"
                placeholder="email@example.com"
                value={email}
                onChange={(e) => handleChange(e.target.value)}
                className={error ? 'border-red-500' : ''}
                autoComplete="email"
                autoFocus
              />
              {error && <p id="email-error" role="alert" className="text-sm text-red-700">{error}</p>}
            </div>
          </CardContent>

          <CardFooter className="flex flex-col space-y-4">
            <Button
              type="submit"
              className="w-full"
              disabled={forgotPasswordMutation.isPending}
            >
              {forgotPasswordMutation.isPending ? 'Đang gửi...' : 'Gửi yêu cầu qua email'}
            </Button>

            <BackToLoginLink />
          </CardFooter>
        </form>
      </Card>
    </div>
  );
};

export default ForgotPassword;
