import Link from 'next/link';
export default function NotFound() {
  return (
    <main id="main" className="content">
      <h1>Page not found</h1>
      <p>This page may have moved or you may need workspace access.</p>
      <Link className="btn" href="/workspaces">
        View workspaces
      </Link>
    </main>
  );
}
