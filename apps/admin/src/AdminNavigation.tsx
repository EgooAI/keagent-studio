import { useEffect, useRef, useState } from "react";
import {
  Button,
  Input,
  Menu,
  Modal,
  type InputRef,
  type MenuProps,
} from "antd";
import {
  ArrowUpRight,
  ChevronRight,
  Clock3,
  LayoutGrid,
  Search,
} from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import {
  dashboard,
  pages,
  sections,
  searchPages,
  type AdminPage,
} from "./admin-navigation";

const groups = Object.entries(sections).filter(
  ([name]) => name !== dashboard.group,
);
const items: MenuProps["items"] = [
  {
    key: dashboard.href,
    label: dashboard.label,
    icon: <sections.总览 size={17} />,
  },
  ...groups.map(([group, Icon]) => ({
    key: group,
    label: group,
    icon: <Icon size={17} />,
    children: pages
      .filter((p) => p.group === group)
      .map((p) => ({ key: p.href, label: p.label })),
  })),
];

export function AdminMenu({
  page,
  collapsed,
}: {
  page: AdminPage;
  collapsed: boolean;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState<string[]>([]);
  useEffect(() => {
    setOpen(collapsed || page === dashboard ? [] : [page.group]);
  }, [page, collapsed]);
  return (
    <Menu
      mode="inline"
      selectedKeys={[page.href]}
      items={items}
      openKeys={open}
      onOpenChange={(keys) =>
        setOpen(keys.filter((k) => !open.includes(k)).slice(-1))
      }
      onClick={({ key }) => {
        if (collapsed) setOpen([]);
        navigate(key);
      }}
    />
  );
}

export function AdminFinder({ page }: { page: AdminPage }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [recent, setRecent] = useState<AdminPage[]>([]);
  const input = useRef<InputRef>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (page !== dashboard)
      setRecent((prev) =>
        [page, ...prev.filter((p) => p !== page)].slice(0, 5),
      );
  }, [page]);
  function show() {
    setQuery("");
    setIndex(0);
    setOpen(true);
  }
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        if (
          Array.from(
            document.querySelectorAll('[role="dialog"],[role="alertdialog"]'),
          ).some((dialog) => dialog.getClientRects().length)
        )
          return;
        e.preventDefault();
        show();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const term = query.trim();
  const results = term
    ? searchPages(term)
    : recent.length
      ? recent
      : pages.slice(1, 6);
  const options: { label: string; href: string; group: string }[] = results.map(
    (p) => ({
      label: p.label,
      href: p.href,
      group: p.group,
    }),
  );
  if (term) {
    const q = encodeURIComponent(term);
    options.push(
      {
        label: "搜索账号「" + term + "」",
        href: "/admin/users?tab=all&banned=all&q=" + q,
        group: "姓名 / 手机号 / 邮箱",
      },
      {
        label: "搜索门店「" + term + "」",
        href: "/admin/users?q=" + q,
        group: "店名 / 城市 / 成员",
      },
    );
  }
  function choose(href: string) {
    setOpen(false);
    navigate(href);
  }
  useEffect(() => {
    if (open)
      list.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [index, open, term]);
  return (
    <>
      <Button
        className="admin-search-trigger"
        onClick={show}
        icon={<Search size={15} />}
        aria-label="搜索功能、账号或门店"
      >
        搜索功能、账号或门店
        <kbd>{navigator.platform.includes("Mac") ? "⌘ K" : "Ctrl K"}</kbd>
      </Button>
      <Modal
        open={open}
        title="搜索功能、账号或门店"
        onCancel={() => setOpen(false)}
        footer={null}
        width={560}
        afterOpenChange={(visible) => {
          if (visible) input.current?.focus();
        }}
      >
        <Input
          ref={input}
          size="large"
          allowClear
          prefix={<Search size={17} />}
          value={query}
          placeholder="输入功能、旧菜单名、姓名或门店名"
          role="combobox"
          aria-label="查找后台功能、账号或门店"
          aria-expanded={open}
          aria-controls="admin-search-list"
          aria-activedescendant={"admin-option-" + index}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
            if (list.current) list.current.scrollTop = 0;
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              setIndex(
                (index + (e.key === "ArrowUp" ? -1 : 1) + options.length) %
                  options.length,
              );
            } else if (e.key === "Enter" && options[index]) {
              e.preventDefault();
              choose(options[index].href);
            }
          }}
        />
        <div className="admin-search-caption">
          {term
            ? results.length
              ? "匹配功能 · " + results.length
              : "没有匹配的功能，可按账号或门店查询"
            : recent.length
              ? "最近访问"
              : "常用入口"}
        </div>
        <div
          ref={list}
          className="admin-search-list"
          id="admin-search-list"
          role="listbox"
          aria-label="搜索结果"
        >
          {options.map((option, i) => (
            <button
              key={option.href}
              type="button"
              role="option"
              onMouseMove={() => setIndex(i)}
              aria-selected={index === i}
              id={"admin-option-" + i}
              tabIndex={-1}
              onClick={() => choose(option.href)}
            >
              <span>{option.label}</span>
              <small>{option.group}</small>
              <ArrowUpRight size={15} />
            </button>
          ))}
        </div>
        <div className="admin-search-help">
          ↑ ↓ 选择　 Enter 打开　 Esc 关闭
        </div>
      </Modal>
      {page !== dashboard && (
        <div className="admin-breadcrumb">
          <Link to={dashboard.href}>工作台</Link>
          <ChevronRight size={13} />
          {page.group}
          <ChevronRight size={13} />
          <span>{page.label}</span>
        </div>
      )}
      {page === dashboard && (
        <div className="admin-breadcrumb">
          <Clock3 size={14} />
          最近访问
          {recent.length ? (
            recent.slice(0, 3).map((p) => (
              <Link key={p.href} to={p.href}>
                {p.label}
              </Link>
            ))
          ) : (
            <span>暂无记录</span>
          )}
        </div>
      )}
    </>
  );
}

export function FunctionDirectory() {
  const [open, setOpen] = useState(false);
  return (
    <section className="admin-directory">
      <div className="admin-directory-bar">
        <Button
          type={open ? "primary" : "default"}
          icon={<LayoutGrid size={15} />}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "收起目录" : "全部功能"}
        </Button>
        {[
          "/admin/users",
          "/admin/users?tab=all",
          "/admin/orders?tab=topup",
          "/admin/tasks",
          "/admin/announcements",
        ].map((href) => (
          <Link key={href} to={href}>
            {pages.find((p) => p.href === href)?.label}
          </Link>
        ))}
      </div>
      {open && (
        <div className="admin-directory-body">
          {groups.map(([group, Icon]) => (
            <div key={group}>
              <strong>
                <Icon size={16} />
                {group}
              </strong>
              <div>
                {pages
                  .filter((p) => p.group === group)
                  .map((p) => (
                    <Link key={p.href} to={p.href}>
                      {p.label}
                    </Link>
                  ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
