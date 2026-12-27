import { focusFirstError } from '@/lib/asyncFormErrors';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useLogin } from '@/hooks/useAuth';
import { isNativeIos } from '@/lib/mobileRuntime';
import { hideAppSplash } from '@/lib/appSplash';
import { resolveLoginRedirect } from '@/lib/authRedirect';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Eye, EyeOff, Building2 } from 'lucide-react';

const Login = () => {
  const location = useLocation();
  const nativeSlot = isNativeIos() ? import.meta.env.VITE_IOS_TEST_PROJECT : undefined;
  const expectedHost = nativeSlot === 'greenx' ? 'greenx.localhost' : 'localhost';
  const projectLabel = nativeSlot === 'greenx' ? 'Greenx Pro' : 'iHome CRM Free';
  const [formData, setFormData] = useState({
    identifier: '', // Can be phone or email
    password: '',
    rememberMe: false,
  });
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  // Trang đăng nhập là nội dung đầu khi chưa auth → ẩn splash khi đã hiện form.
  useEffect(() => {
    hideAppSplash();
  }, []);

  const loginMutation = useLogin();

  const validateForm = () => {
    const newErrors: Record<string, string> = {};

    if (!formData.identifier.trim()) {
      newErrors.identifier = 'Tài Khoản không được để trống';
    }

    if (!formData.password) {
      newErrors.password = 'Mật khẩu không được để trống';
    }

    setErrors(newErrors);
    void focusFirstError(newErrors, { order: ['identifier', 'password'] });
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    if (!validateForm()) return;

    loginMutation.mutate({
      identifier: formData.identifier, // Can be phone or email
      password: formData.password,
      rememberMe: formData.rememberMe,
      redirectTo: resolveLoginRedirect(location.search, location.state),
    }, { onError: (error: Error & { code?: string }) => {
      if (error.code === 'invalid_credentials' || error.message === 'Invalid login credentials') {
        const invalid = { identifier: 'Email/số điện thoại hoặc mật khẩu không đúng.', password: 'Kiểm tra lại thông tin đăng nhập.' };
        setErrors(invalid); void focusFirstError(invalid, { order: ['identifier', 'password'] });
      }
    } });
  };

  const handleChange = (field: string, value: string | boolean) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
    // Clear error when user starts typing
    if (typeof value === 'string' && errors[field]) {
      setErrors((prev) => ({ ...prev, [field]: '' }));
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-indigo-100 p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="space-y-1">
          <div className="flex items-center justify-center mb-4">
            <div className="h-12 w-12 rounded-full bg-primary flex items-center justify-center">
              <Building2 className="h-6 w-6 text-white" />
            </div>
          </div>
          <CardTitle className="text-2xl font-bold text-center">Đăng nhập</CardTitle>
          <CardDescription className="text-center">
            {nativeSlot
              ? (window.location.hostname === expectedHost ? projectLabel : 'Sai môi trường iPhone')
              : 'Đăng nhập để quản lý bất động sản của bạn'}
          </CardDescription>
        </CardHeader>
        <form onSubmit={handleSubmit}>
          <CardContent className="space-y-4">
            {/* Phone or Email */}
            <div className="space-y-2">
              <Label htmlFor="identifier">Tài Khoản</Label>
              <Input
                id="identifier" name="identifier" aria-invalid={!!errors.identifier} aria-describedby={errors.identifier ? "identifier-error" : undefined}
                type="text"
                value={formData.identifier}
                onChange={(e) => handleChange('identifier', e.target.value)}
                className={errors.identifier ? 'border-red-500' : ''}
                autoComplete="username"
              />
              {errors.identifier && (
                <p id="identifier-error" role="alert" className="text-sm text-red-500">{errors.identifier}</p>
              )}
            </div>

            {/* Password */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="password">Mật khẩu</Label>
                <Link
                  to="/forgot-password"
                  className="text-sm text-primary hover:underline"
                >
                  Quên mật khẩu?
                </Link>
              </div>
              <div className="relative">
                <Input
                  id="password" name="password" aria-invalid={!!errors.password} aria-describedby={errors.password ? "password-error" : undefined}
                  type={showPassword ? 'text' : 'password'}
                  value={formData.password}
                  onChange={(e) => handleChange('password', e.target.value)}
                  className={errors.password ? 'border-red-500' : ''}
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {errors.password && (
                <p id="password-error" role="alert" className="text-sm text-red-500">{errors.password}</p>
              )}
            </div>

            {/* Remember Me */}
            <div className="flex items-center space-x-2">
              <Checkbox
                id="rememberMe"
                checked={formData.rememberMe}
                onCheckedChange={(checked) => handleChange('rememberMe', checked as boolean)}
              />
              <label
                htmlFor="rememberMe"
                className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
              >
                Ghi nhớ đăng nhập
              </label>
            </div>
          </CardContent>

          <CardFooter className="flex flex-col space-y-4">
            <Button
              type="submit"
              className="w-full"
              disabled={loginMutation.isPending}
            >
              {loginMutation.isPending ? 'Đang đăng nhập...' : 'Đăng nhập'}
            </Button>
          </CardFooter>
        </form>
      </Card>
    </div>
  );
};

export default Login;
