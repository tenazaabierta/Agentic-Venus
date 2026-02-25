import { getAuthCookie, verifyToken } from "@/lib/auth";
import { redirect } from "next/navigation";

type AdminLoginPageProps = {
  searchParams?: {
    status?: string | string[];
    message?: string | string[];
  };
};

function getSearchValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function getErrorMessage(code: string): string {
  if (code === "missing_credentials") return "Username and password are required.";
  if (code === "invalid_credentials") return "Invalid username or password.";
  return "Unable to sign in.";
}

export default async function AdminLoginPage({ searchParams }: AdminLoginPageProps) {
  const token = getAuthCookie();
  if (token) {
    try {
      const auth = await verifyToken(token);
      if (auth.role === "ADMIN") redirect("/admin");
      redirect("/dashboard");
    } catch {
      // Ignore invalid token and show login form
    }
  }

  const status = getSearchValue(searchParams?.status);
  const messageCode = getSearchValue(searchParams?.message);
  const showError = status === "error";

  return (
    <div className="auth-page">
      <div className="auth-card" style={{ maxWidth: 420 }}>
        <span className="auth-logo">cashbridge</span>
        <p className="auth-subtitle" style={{ marginBottom: 20 }}>Admin access</p>

        {showError ? (
          <p className="muted text-xs" style={{ color: "var(--color-danger)", marginBottom: 12 }}>
            {getErrorMessage(messageCode)}
          </p>
        ) : null}

        <form method="POST" action="/api/auth/admin/login">
          <div className="form-group">
            <label htmlFor="username">Username</label>
            <input
              id="username"
              name="username"
              className="input"
              type="text"
              autoComplete="username"
              placeholder="ADMIN"
              required
            />
          </div>

          <div className="form-group">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              name="password"
              className="input"
              type="password"
              autoComplete="current-password"
              placeholder="••••••"
              required
            />
          </div>

          <button className="btn btn-primary btn-full" type="submit">
            Sign in to admin
          </button>
        </form>

        <p className="muted text-xs" style={{ marginTop: 12 }}>
          User access: <a href="/login">go to passkey login</a>
        </p>
      </div>
    </div>
  );
}
