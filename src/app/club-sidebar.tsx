import Link from "next/link";

const navigation = [
  { label: "Overview", code: "01", href: "/", page: "overview" },
  { label: "Matches", code: "02" },
  { label: "Squad", code: "03" },
  { label: "Analytics", code: "04", href: "/analytics", page: "analytics" },
  { label: "Records", code: "05" },
];

export default function ClubSidebar({
  activePage,
  hosted = false,
}: {
  activePage: "overview" | "analytics";
  hosted?: boolean;
}) {
  return (
    <aside className="sidebar">
      <Link className="brand-lockup" href="/" aria-label="Fr3sh FC overview">
        <span className="club-mark" aria-hidden="true">F</span>
        <span>
          <strong>FR3SH FC</strong>
          <small>CLUB INTELLIGENCE</small>
        </span>
      </Link>

      <div className="sidebar-section-label">CLUBHOUSE</div>
      <nav className="primary-nav" aria-label="Main navigation">
        {navigation.map((item) => {
          const isActive = item.page === activePage;
          const className = isActive
            ? "nav-item active"
            : item.href
              ? "nav-item"
              : "nav-item disabled";
          const content = (
            <>
              <span className="nav-code">{item.code}</span>
              <span>{item.label}</span>
              {!item.href && <span className="nav-soon">SOON</span>}
            </>
          );

          return item.href ? (
            <Link
              aria-current={isActive ? "page" : undefined}
              className={className}
              href={item.href}
              key={item.label}
            >
              {content}
            </Link>
          ) : (
            <a
              aria-disabled="true"
              className={className}
              key={item.label}
              tabIndex={-1}
            >
              {content}
            </a>
          );
        })}
      </nav>

      <div className="sidebar-bottom">
        <div className="connection-indicator">
          <span className="status-dot" />
          <span>{hosted ? "Hosted archive ready" : "SQLite archive ready"}</span>
        </div>
        <p>{hosted ? "Hosted workspace" : "Local workspace"}<br />Single-club archive</p>
      </div>
    </aside>
  );
}
