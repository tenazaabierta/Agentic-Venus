export default function SetupPage() {
  return (
    <div className="container">
      <h1>Admin Bootstrap</h1>
      <p className="muted">
        This is a one-time step to create the first <span className="badge">ADMIN</span> user.
        You need <span className="badge">ADMIN_SETUP_KEY</span>.
      </p>

      <div className="card" style={{ maxWidth: 620 }}>
        <form method="POST" action="/api/admin/bootstrap">
          <label>Setup Key</label>
          <input className="input" name="setupKey" placeholder="ADMIN_SETUP_KEY" required />

          <div style={{ height: 12 }} />

          <label>Admin Phone</label>
          <input className="input" name="phone" placeholder="+549..." required />

          <div style={{ height: 12 }} />

          <label>Admin Name (optional)</label>
          <input className="input" name="name" placeholder="Office Admin" />

          <div style={{ height: 12 }} />

          <label>Admin PIN</label>
          <input className="input" name="pin" placeholder="6 digits" required />

          <div style={{ height: 16 }} />
          <button className="btn" type="submit">Create Admin</button>
        </form>
      </div>
    </div>
  );
}
