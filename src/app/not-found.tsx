import Link from 'next/link';

/** Root 404 page. Kept minimal and bilingual so the framework's /_not-found entry always resolves. */
export default function NotFound() {
  return (
    <main style={{ padding: '4rem 1.5rem', textAlign: 'center' }}>
      <h1>404</h1>
      <p>الصفحة غير موجودة · The page was not found.</p>
      <p>
        <Link href="/">الرئيسية · Home</Link>
      </p>
    </main>
  );
}
