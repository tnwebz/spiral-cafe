"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  Activity,
  Cpu,
  Layers,
  Zap,
  AlertTriangle,
  CheckCircle2,
  Clock,
  RefreshCw,
  Server,
  Database,
  Printer,
  Globe,
  HardDrive,
  BarChart3,
  TrendingUp,
  TrendingDown,
  ShieldAlert,
  ShieldCheck,
  Pause,
  Play,
  Calendar,
  ExternalLink,
  Info,
  ChevronDown,
  ArrowUpRight,
  Sparkles,
} from "lucide-react";
import {
  AreaChart,
  Area,
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from "recharts";
import { WorkerMonitoringData, WorkerTimeSeriesPoint } from "@/lib/cloudflare/types";

interface WorkerMonitoringDashboardProps {
  onNotify?: (msg: string, isError?: boolean) => void;
}

export default function WorkerMonitoringDashboard({ onNotify }: WorkerMonitoringDashboardProps) {
  const [data, setData] = useState<WorkerMonitoringData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedWorker, setSelectedWorker] = useState("spiral-cafe2");
  const [period, setPeriod] = useState<"today" | "yesterday" | "7d" | "30d" | "custom">("today");
  const [customDate, setCustomDate] = useState<string>("");
  const [autoRefresh, setAutoRefresh] = useState(false); // Default to Manual Refresh only (no repeated automatic polling)
  const [countdown, setCountdown] = useState(60);
  const [activeTab, setActiveTab] = useState<"invocations" | "subrequests" | "performance" | "errors" | "quota">("invocations");

  const countdownTimerRef = useRef<NodeJS.Timeout | null>(null);

  // 1. Fetch live telemetry from protected API endpoint
  const fetchTelemetry = useCallback(
    async (isManual = false) => {
      if (isManual) setRefreshing(true);
      try {
        const query = new URLSearchParams({
          period,
          worker: selectedWorker,
          ...(period === "custom" && customDate
            ? { customStart: customDate, customEnd: customDate }
            : {}),
        });

        const res = await fetch(`/api/admin/data-management/workers-analytics?${query.toString()}`);
        const json = await res.json();

        setData(json);
        setCountdown(60); // reset countdown timer on fresh fetch
      } catch (err: any) {
        console.error("Telemetry fetch error:", err);
        if (onNotify) onNotify("Failed to fetch Cloudflare telemetry.", true);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [period, selectedWorker, customDate, onNotify]
  );

  useEffect(() => {
    fetchTelemetry();
  }, [fetchTelemetry]);

  // 2. Auto-refresh counter effect (every 60s)
  useEffect(() => {
    if (!autoRefresh) {
      if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
      return;
    }

    countdownTimerRef.current = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          fetchTelemetry();
          return 60;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
    };
  }, [autoRefresh, fetchTelemetry]);

  // Metric Comparison helper
  const renderComparison = (current: number, previous?: number, suffix = "", invertPositive = false) => {
    if (previous === undefined || previous === 0) {
      return <span className="text-zinc-400 text-xs">No prior baseline</span>;
    }

    const diff = current - previous;
    const pct = Math.round((diff / previous) * 100);
    const isUp = diff > 0;
    const isGood = invertPositive ? !isUp : isUp;

    return (
      <div className="flex items-center gap-1 text-[11px] font-bold">
        {isUp ? (
          <TrendingUp size={13} className={isGood ? "text-emerald-600" : "text-rose-600"} />
        ) : (
          <TrendingDown size={13} className={isGood ? "text-emerald-600" : "text-rose-600"} />
        )}
        <span className={isGood ? "text-emerald-700" : "text-rose-700"}>
          {isUp ? `+${pct}%` : `${pct}%`}
        </span>
        <span className="text-zinc-400 font-medium">vs prior period</span>
      </div>
    );
  };

  // If loading initially with no data
  if (loading && !data) {
    return (
      <div className="bg-white rounded-3xl border border-black/5 shadow-2xs p-8 text-center space-y-4">
        <div className="w-10 h-10 border-3 border-[#CA340A] border-t-transparent rounded-full animate-spin mx-auto" />
        <p className="font-heading font-bold text-sm text-zinc-600">
          Connecting to Cloudflare Workers Analytics API...
        </p>
      </div>
    );
  }

  // If Cloudflare API Token is NOT yet configured: Show Secure Setup Screen
  if (data && !data.configured) {
    return (
      <div className="bg-white rounded-3xl border border-black/5 shadow-2xs p-6 sm:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-zinc-100 pb-5">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-orange-50 border border-orange-200/60 flex items-center justify-center text-[#CA340A]">
              <Zap size={24} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-heading font-black text-xl text-[#2C1710]">
                  Cloudflare Workers Telemetry
                </h3>
                <span className="text-[10px] font-extrabold uppercase px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200/60">
                  Setup Required
                </span>
              </div>
              <p className="text-xs text-zinc-500 mt-0.5">
                Connect your official read-only Cloudflare API token to stream edge invocations, CPU times, and subrequests.
              </p>
            </div>
          </div>

          <button
            onClick={() => fetchTelemetry(true)}
            disabled={refreshing}
            className="px-4 py-2 bg-zinc-100 hover:bg-zinc-200 text-zinc-800 rounded-xl text-xs font-bold font-heading flex items-center gap-1.5 transition-all self-start sm:self-auto cursor-pointer"
          >
            <RefreshCw size={13} className={refreshing ? "animate-spin" : ""} />
            <span>Check Status</span>
          </button>
        </div>

        {/* Setup Instruction Steps */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-4 text-xs text-zinc-600">
            <h4 className="font-heading font-black text-sm text-[#2C1710] flex items-center gap-2">
              <span className="w-5 h-5 rounded-full bg-[#2C1710] text-white text-[10px] flex items-center justify-center">
                1
              </span>
              Create Cloudflare Read-Only API Token
            </h4>
            <p>
              Navigate to your Cloudflare Dashboard &rarr; <strong>My Profile</strong> &rarr; <strong>API Tokens</strong> &rarr; <strong>Create Token</strong>.
            </p>
            <div className="bg-zinc-50 p-4 rounded-2xl border border-zinc-200/80 space-y-2 font-mono text-[11px]">
              <div className="text-zinc-500 font-sans font-bold text-xs uppercase">Required Token Permissions:</div>
              <div className="flex items-center gap-2 text-zinc-800">
                <CheckCircle2 size={14} className="text-emerald-600 shrink-0" />
                <span>Account &gt; Account Analytics &gt; Read</span>
              </div>
              <div className="flex items-center gap-2 text-zinc-800">
                <CheckCircle2 size={14} className="text-emerald-600 shrink-0" />
                <span>Account &gt; Workers Scripts &gt; Read</span>
              </div>
            </div>
          </div>

          <div className="space-y-4 text-xs text-zinc-600">
            <h4 className="font-heading font-black text-sm text-[#2C1710] flex items-center gap-2">
              <span className="w-5 h-5 rounded-full bg-[#2C1710] text-white text-[10px] flex items-center justify-center">
                2
              </span>
              Add Environment Secret
            </h4>
            <p>
              Add the token into your server environment variables or Cloudflare Worker secrets. The dashboard will automatically read it.
            </p>
            <div className="bg-zinc-900 text-zinc-100 p-4 rounded-2xl border border-zinc-800 font-mono text-[11px] space-y-2">
              <div className="text-zinc-400"># Cloudflare Account ID:</div>
              <div className="text-emerald-400 select-all">{data.accountId}</div>
              <div className="text-zinc-400 mt-2"># In menu-card/.env.local or wrangler:</div>
              <div className="text-sky-300 select-all">CLOUDFLARE_API_TOKEN=your_token_here</div>
            </div>
          </div>
        </div>

        {/* Security Notice */}
        <div className="bg-emerald-50/60 border border-emerald-200/60 rounded-2xl p-4 flex items-start gap-3">
          <ShieldCheck size={18} className="text-emerald-600 shrink-0 mt-0.5" />
          <div className="text-xs text-emerald-950 space-y-1">
            <div className="font-bold">Enterprise Security Compliant</div>
            <p className="text-emerald-800 text-[11px] leading-relaxed">
              Cloudflare API tokens are securely read on the server only and are never transmitted to browser clients or stored in frontend memory. Direct printer connector traffic (127.0.0.1) and internal Supabase transactions are isolated.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const metrics = data?.metrics || {
    totalInvocations: 0,
    totalSubrequests: 0,
    staticAssetRequests: 0,
    assetCacheHitRate: 0,
    totalErrors: 0,
    errorRate: 0,
    requestsPerSecond: 0,
    medianCpuTimeMs: 0,
    p75CpuTimeMs: 0,
    p99CpuTimeMs: 0,
    medianDurationMs: 0,
  };

  const prev = data?.previousPeriodMetrics;
  const quota = data?.quota;
  const timeline = data?.timeline || [];
  const subrequests = data?.subrequests || [];
  const deployments = data?.deployments || [];
  const alerts = data?.alerts || [];

  return (
    <div className="bg-white rounded-3xl border border-black/5 shadow-2xs p-6 sm:p-8 space-y-7">
      {/* ----------------------------------------------------------------- */}
      {/* HEADER: Deployment Selector + Period Filter + Refresh Controls */}
      {/* ----------------------------------------------------------------- */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5 border-b border-zinc-100 pb-6">
        <div className="flex items-start gap-3.5">
          <div className="w-12 h-12 rounded-2xl bg-orange-50 border border-orange-200/60 flex items-center justify-center text-[#CA340A] shrink-0">
            <Zap size={24} />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-heading font-black text-xl text-[#2C1710]">
                Cloudflare Workers Telemetry
              </h3>
              <span className="inline-flex items-center gap-1 text-[10px] font-extrabold uppercase px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/60">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                Live Edge Analytics
              </span>
            </div>
            <p className="text-xs text-zinc-500 mt-0.5">
              Real-time invocation metrics, CPU runtime execution, subrequests, and daily quota tracking from Cloudflare GraphQL API.
            </p>
          </div>
        </div>

        {/* Controls: Worker Select + Time Range + Refresh */}
        <div className="flex items-center gap-2 flex-wrap self-start lg:self-auto">
          {/* Worker Selector */}
          <div className="relative">
            <select
              value={selectedWorker}
              onChange={(e) => setSelectedWorker(e.target.value)}
              className="appearance-none bg-zinc-50 hover:bg-zinc-100 border border-zinc-200 text-[#2C1710] font-heading font-bold text-xs rounded-xl px-3.5 py-2 pr-8 transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#CA340A]/20"
            >
              <option value="spiral-cafe2">spiral-cafe2 (Primary Production)</option>
              <option value="spiral-cafe">spiral-cafe (Staging / Backup)</option>
              <option value="spiral-cafe-app">spiral-cafe-app (Mobile PWA)</option>
              <option value="all">All Deployments (Account-wide)</option>
            </select>
            <ChevronDown size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 pointer-events-none" />
          </div>

          {/* Time Filter Pills: Today, Yesterday, 7 Days, 30 Days, Specific Date */}
          <div className="flex items-center bg-zinc-100 p-1 rounded-xl">
            {(
              [
                { id: "today", label: "Today" },
                { id: "yesterday", label: "Yesterday" },
                { id: "7d", label: "7 Days" },
                { id: "30d", label: "30 Days" },
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                onClick={() => setPeriod(p.id)}
                className={`px-3 py-1 text-xs font-bold font-heading rounded-lg transition-all cursor-pointer ${
                  period === p.id
                    ? "bg-white text-[#2C1710] shadow-2xs"
                    : "text-zinc-500 hover:text-zinc-900"
                }`}
              >
                {p.label}
              </button>
            ))}

            {/* Specific Date Picker */}
            <div className="relative pl-1">
              <input
                type="date"
                value={customDate}
                onChange={(e) => {
                  setCustomDate(e.target.value);
                  setPeriod("custom");
                }}
                className={`text-xs font-heading font-bold rounded-lg px-2 py-1 border transition-all cursor-pointer focus:outline-none ${
                  period === "custom"
                    ? "bg-white text-[#2C1710] border-zinc-300 shadow-2xs"
                    : "bg-transparent text-zinc-500 border-transparent hover:text-zinc-900"
                }`}
                title="Select Specific Calendar Day"
              />
            </div>
          </div>

          {/* Manual Refresh Button */}
          <button
            onClick={() => fetchTelemetry(true)}
            disabled={refreshing}
            className="px-3 py-1.5 bg-[#2C1710] hover:bg-[#3B1220] text-white rounded-xl text-xs font-bold font-heading flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50 shadow-2xs"
            title="Refresh Latest Telemetry"
          >
            <RefreshCw size={13} className={refreshing ? "animate-spin text-amber-400" : ""} />
            <span>{refreshing ? "Fetching..." : "Refresh"}</span>
          </button>

          {/* Auto Refresh Toggle (Manual by default) */}
          <button
            onClick={() => setAutoRefresh(!autoRefresh)}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold font-heading flex items-center gap-1.5 border transition-all cursor-pointer ${
              autoRefresh
                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                : "bg-zinc-100 text-zinc-500 border-zinc-200 hover:bg-zinc-200"
            }`}
            title={autoRefresh ? "Pause auto-refresh" : "Enable 60s auto-refresh"}
          >
            {autoRefresh ? <Pause size={12} /> : <Play size={12} />}
            <span>{autoRefresh ? `Live (${countdown}s)` : "Auto-Refresh Off"}</span>
          </button>
        </div>
      </div>

      {/* Active Time Window Status Banner */}
      <div className="flex items-center justify-between bg-zinc-50 px-4 py-2.5 rounded-xl border border-zinc-200/70 text-xs">
        <div className="flex items-center gap-2 text-zinc-700 font-medium">
          <Calendar size={14} className="text-[#CA340A]" />
          <span>
            {period === "today" && "Viewing Today's metrics (12:00 AM IST – Current time)"}
            {period === "yesterday" && "Viewing Yesterday's full day metrics (12:00 AM – 11:59 PM IST)"}
            {period === "7d" && "Viewing Last 7 Calendar Days (aggregated)"}
            {period === "30d" && "Viewing Last 30 Calendar Days (aggregated)"}
            {period === "custom" && (customDate ? `Viewing Specific Day: ${customDate} (12:00 AM – 11:59 PM IST)` : "Pick a calendar date to view that specific day")}
          </span>
        </div>
        <div className="text-[11px] text-zinc-400 font-mono">
          Timezone: Asia/Kolkata (IST, UTC+5:30)
        </div>
      </div>

      {/* ----------------------------------------------------------------- */}
      {/* METRIC OVERVIEW: 8 Core Metric Cards */}
      {/* ----------------------------------------------------------------- */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-4 gap-4">
        {/* Metric 1: Total Invocations */}
        <div className="bg-[#faf9f5] p-4 sm:p-5 rounded-2xl border border-black/5 shadow-2xs space-y-2">
          <div className="flex items-center justify-between text-zinc-500">
            <span className="text-xs font-heading font-extrabold uppercase tracking-wide">
              Worker Invocations
            </span>
            <Activity size={16} className="text-[#CA340A]" />
          </div>
          <div className="text-2xl sm:text-3xl font-heading font-black text-[#09090b]">
            {metrics.totalInvocations.toLocaleString()}
          </div>
          {renderComparison(metrics.totalInvocations, prev?.totalInvocations)}
        </div>

        {/* Metric 2: Requests Per Second */}
        <div className="bg-[#faf9f5] p-4 sm:p-5 rounded-2xl border border-black/5 shadow-2xs space-y-2">
          <div className="flex items-center justify-between text-zinc-500">
            <span className="text-xs font-heading font-extrabold uppercase tracking-wide">
              Requests / Sec
            </span>
            <TrendingUp size={16} className="text-indigo-600" />
          </div>
          <div className="text-2xl sm:text-3xl font-heading font-black text-[#09090b]">
            {metrics.requestsPerSecond.toFixed(2)}
          </div>
          {renderComparison(metrics.requestsPerSecond, prev?.requestsPerSecond)}
        </div>

        {/* Metric 3: Outbound Subrequests */}
        <div className="bg-[#faf9f5] p-4 sm:p-5 rounded-2xl border border-black/5 shadow-2xs space-y-2">
          <div className="flex items-center justify-between text-zinc-500">
            <span className="text-xs font-heading font-extrabold uppercase tracking-wide">
              Subrequests
            </span>
            <Layers size={16} className="text-sky-600" />
          </div>
          <div className="text-2xl sm:text-3xl font-heading font-black text-[#09090b]">
            {metrics.totalSubrequests.toLocaleString()}
          </div>
          {renderComparison(metrics.totalSubrequests, prev?.totalSubrequests)}
        </div>

        {/* Metric 4: Median CPU Time */}
        <div className="bg-[#faf9f5] p-4 sm:p-5 rounded-2xl border border-black/5 shadow-2xs space-y-2">
          <div className="flex items-center justify-between text-zinc-500">
            <span className="text-xs font-heading font-extrabold uppercase tracking-wide">
              Median CPU Time
            </span>
            <Cpu size={16} className="text-purple-600" />
          </div>
          <div className="text-2xl sm:text-3xl font-heading font-black text-[#09090b]">
            {metrics.medianCpuTimeMs} <span className="text-sm font-normal text-zinc-500">ms</span>
          </div>
          {renderComparison(metrics.medianCpuTimeMs, prev?.medianCpuTimeMs, "ms", true)}
        </div>

        {/* Metric 5: Error Count & Rate */}
        <div className="bg-[#faf9f5] p-4 sm:p-5 rounded-2xl border border-black/5 shadow-2xs space-y-2">
          <div className="flex items-center justify-between text-zinc-500">
            <span className="text-xs font-heading font-extrabold uppercase tracking-wide">
              Errors &amp; Rate
            </span>
            <AlertTriangle size={16} className={metrics.totalErrors > 0 ? "text-rose-500" : "text-emerald-500"} />
          </div>
          <div className="text-2xl sm:text-3xl font-heading font-black text-[#09090b]">
            {metrics.totalErrors} <span className="text-xs font-bold text-zinc-500">({metrics.errorRate}%)</span>
          </div>
          {renderComparison(metrics.totalErrors, prev?.totalErrors, "", true)}
        </div>

        {/* Metric 6: Static Assets Served */}
        <div className="bg-[#faf9f5] p-4 sm:p-5 rounded-2xl border border-black/5 shadow-2xs space-y-2">
          <div className="flex items-center justify-between text-zinc-500">
            <span className="text-xs font-heading font-extrabold uppercase tracking-wide">
              Static CDN Assets
            </span>
            <Globe size={16} className="text-emerald-600" />
          </div>
          <div className="text-2xl sm:text-3xl font-heading font-black text-[#09090b]">
            {metrics.staticAssetRequests.toLocaleString()}
          </div>
          <div className="text-[11px] font-bold text-emerald-700 flex items-center gap-1">
            <CheckCircle2 size={12} />
            <span>{metrics.assetCacheHitRate}% Edge Cache Hit</span>
          </div>
        </div>

        {/* Metric 7: P99 Tail Latency */}
        <div className="bg-[#faf9f5] p-4 sm:p-5 rounded-2xl border border-black/5 shadow-2xs space-y-2">
          <div className="flex items-center justify-between text-zinc-500">
            <span className="text-xs font-heading font-extrabold uppercase tracking-wide">
              P99 CPU Spike
            </span>
            <HardDrive size={16} className="text-amber-600" />
          </div>
          <div className="text-2xl sm:text-3xl font-heading font-black text-[#09090b]">
            {metrics.p99CpuTimeMs} <span className="text-sm font-normal text-zinc-500">ms</span>
          </div>
          <div className="text-[11px] font-medium text-zinc-500">
            P75: {metrics.p75CpuTimeMs} ms
          </div>
        </div>

        {/* Metric 8: Free Quota Consumed */}
        <div className="bg-[#faf9f5] p-4 sm:p-5 rounded-2xl border border-black/5 shadow-2xs space-y-2">
          <div className="flex items-center justify-between text-zinc-500">
            <span className="text-xs font-heading font-extrabold uppercase tracking-wide">
              Daily Free Quota
            </span>
            <Zap size={16} className={quota?.isCritical ? "text-rose-500" : quota?.isWarning ? "text-amber-500" : "text-emerald-500"} />
          </div>
          <div className="text-2xl sm:text-3xl font-heading font-black text-[#09090b]">
            {quota?.percentageUsed ?? 0}%
          </div>
          <div className="text-[11px] font-medium text-zinc-500">
            {(quota?.remainingRequests ?? 0).toLocaleString()} left today
          </div>
        </div>
      </div>

      {/* ----------------------------------------------------------------- */}
      {/* QUOTA USAGE & WARNING BAR (Panel E: Cloudflare Usage & Limits) */}
      {/* ----------------------------------------------------------------- */}
      {quota && (
        <div className="bg-zinc-50 p-5 rounded-2xl border border-zinc-200/80 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-heading font-extrabold text-[#2C1710]">
                {quota.planName} Allowance
              </span>
              <span className="text-zinc-400">&bull;</span>
              <span className="text-zinc-600 font-mono">
                {quota.requestsToday.toLocaleString()} / {quota.dailyAllowanceRequests.toLocaleString()} requests
              </span>
            </div>
            <div className="flex items-center gap-1.5 text-zinc-500">
              <Clock size={13} />
              <span>Resets in {quota.timeUntilReset}</span>
            </div>
          </div>

          {/* Color-coded Progress Bar */}
          <div className="w-full h-3 bg-zinc-200 rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-500 ${
                quota.isCritical
                  ? "bg-rose-500"
                  : quota.isWarning
                  ? "bg-amber-500"
                  : "bg-emerald-500"
              }`}
              style={{ width: `${Math.min(100, Math.max(2, quota.percentageUsed))}%` }}
            />
          </div>

          {/* Quota Threshold Guidance */}
          <div className="flex items-center justify-between text-[11px] text-zinc-500 font-medium pt-1">
            <span>0 requests</span>
            <span className={quota.percentageUsed >= 70 ? "text-amber-600 font-bold" : ""}>
              70% Warning ({Math.round(quota.dailyAllowanceRequests * 0.7).toLocaleString()})
            </span>
            <span className={quota.percentageUsed >= 90 ? "text-rose-600 font-bold" : ""}>
              90% Critical ({Math.round(quota.dailyAllowanceRequests * 0.9).toLocaleString()})
            </span>
            <span>100,000 allowance</span>
          </div>
        </div>
      )}

      {/* ----------------------------------------------------------------- */}
      {/* TAB NAVIGATION: Invocation Analytics | Subrequests | Performance | Errors */}
      {/* ----------------------------------------------------------------- */}
      <div className="flex items-center gap-1 border-b border-zinc-200 pb-px overflow-x-auto">
        {[
          { id: "invocations", label: "Invocation Analytics", icon: Activity },
          { id: "subrequests", label: "Outbound Subrequests", icon: Layers },
          { id: "performance", label: "CPU Performance", icon: Cpu },
          { id: "errors", label: "Error Telemetry", icon: AlertTriangle },
        ].map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`px-4 py-2.5 text-xs font-heading font-extrabold flex items-center gap-2 border-b-2 whitespace-nowrap transition-all cursor-pointer ${
                isActive
                  ? "border-[#CA340A] text-[#CA340A]"
                  : "border-transparent text-zinc-500 hover:text-zinc-900"
              }`}
            >
              <Icon size={14} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* ----------------------------------------------------------------- */}
      {/* PANEL A: INVOCATION ANALYTICS */}
      {/* ----------------------------------------------------------------- */}
      {activeTab === "invocations" && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h4 className="font-heading font-black text-base text-[#2C1710]">
                Worker Invocations Over Time
              </h4>
              <p className="text-xs text-zinc-500">
                Hourly edge requests processed by Cloudflare Workers runtime for {selectedWorker}.
              </p>
            </div>
            <div className="text-xs font-mono font-bold text-zinc-600 bg-zinc-100 px-3 py-1 rounded-xl">
              Peak: {Math.max(0, ...timeline.map((t) => t.requests)).toLocaleString()} req/hr
            </div>
          </div>

          <div className="h-64 w-full bg-[#121118] rounded-2xl p-4 border border-zinc-800 shadow-inner">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={timeline} margin={{ top: 10, right: 10, left: -15, bottom: 0 }}>
                <defs>
                  <linearGradient id="invocationsGlow" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#CA340A" stopOpacity={0.4} />
                    <stop offset="100%" stopColor="#CA340A" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#27272a" strokeOpacity={0.5} />
                <XAxis dataKey="label" tick={{ fill: "#71717a", fontSize: 10 }} tickLine={false} axisLine={false} />
                <YAxis tick={{ fill: "#71717a", fontSize: 10 }} tickLine={false} axisLine={false} />
                <Tooltip
                  cursor={{ stroke: "#CA340A", strokeWidth: 1, strokeDasharray: "4 4" }}
                  content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    const p = payload[0].payload as WorkerTimeSeriesPoint;
                    return (
                      <div className="bg-zinc-900 border border-zinc-700 text-white rounded-xl p-3 text-xs shadow-xl space-y-1">
                        <div className="text-zinc-400 font-bold">{p.label}</div>
                        <div className="text-[#CA340A] font-extrabold text-sm">
                          {p.requests.toLocaleString()} Invocations
                        </div>
                        <div className="text-zinc-400 text-[11px]">
                          Subrequests: {p.subrequests} &bull; Errors: {p.errors}
                        </div>
                      </div>
                    );
                  }}
                />
                <Area
                  type="linear"
                  dataKey="requests"
                  stroke="#CA340A"
                  strokeWidth={2.5}
                  fill="url(#invocationsGlow)"
                  dot={{ r: 2.5, fill: "#CA340A", stroke: "#121118", strokeWidth: 1 }}
                  activeDot={{ r: 5, fill: "#ffffff", stroke: "#CA340A", strokeWidth: 2 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>

          {/* Deployment Versions Table */}
          <div className="space-y-3">
            <h5 className="font-heading font-extrabold text-sm text-[#2C1710]">
              Deployment Version Breakdown
            </h5>
            <div className="border border-zinc-200/80 rounded-2xl overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-zinc-50 border-b border-zinc-200 text-zinc-500 font-heading font-extrabold">
                  <tr>
                    <th className="py-3 px-4">Deployment Script</th>
                    <th className="py-3 px-4">Environment</th>
                    <th className="py-3 px-4 text-right">Invocations</th>
                    <th className="py-3 px-4 text-right">Error Rate</th>
                    <th className="py-3 px-4 text-right">Median CPU</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {deployments.length > 0 ? (
                    deployments.map((dep, idx) => (
                      <tr key={idx} className="hover:bg-zinc-50/50">
                        <td className="py-3 px-4 font-bold font-mono text-[#09090b] flex items-center gap-2">
                          <Server size={14} className="text-[#CA340A]" />
                          <span>{dep.scriptName}</span>
                          {dep.scriptName === "spiral-cafe2" && (
                            <span className="text-[10px] bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded-full border border-emerald-200 font-sans">
                              Active Production
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-zinc-500">Production Edge</td>
                        <td className="py-3 px-4 text-right font-mono font-bold">
                          {dep.invocations.toLocaleString()}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <span
                            className={`font-mono font-bold ${
                              dep.errorRate > 0 ? "text-rose-600" : "text-emerald-600"
                            }`}
                          >
                            {dep.errorRate}%
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-zinc-600">
                          {dep.cpuMedianMs} ms
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={5} className="py-4 text-center text-zinc-400">
                        No deployment telemetry recorded for this timeframe.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ----------------------------------------------------------------- */}
      {/* PANEL B: SUBREQUEST ANALYTICS */}
      {/* ----------------------------------------------------------------- */}
      {activeTab === "subrequests" && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h4 className="font-heading font-black text-base text-[#2C1710]">
                Outbound Worker Subrequests
              </h4>
              <p className="text-xs text-zinc-500">
                Network requests dispatched from Cloudflare Workers to upstream databases, payment gateways, and APIs.
              </p>
            </div>
            <div className="text-xs font-mono font-bold text-zinc-600 bg-zinc-100 px-3 py-1 rounded-xl">
              Total Subrequests: {metrics.totalSubrequests.toLocaleString()}
            </div>
          </div>

          {/* Subrequest Destination Host Cards */}
          <div className="space-y-3">
            {subrequests.map((host, idx) => (
              <div
                key={idx}
                className={`p-4 rounded-2xl border transition-all ${
                  host.isSupabase
                    ? "bg-emerald-50/40 border-emerald-300/80 shadow-2xs"
                    : "bg-zinc-50 border-zinc-200/80"
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                        host.isSupabase
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-zinc-200 text-zinc-700"
                      }`}
                    >
                      {host.isSupabase ? <Database size={20} /> : <Globe size={20} />}
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-sm text-[#09090b]">
                          {host.hostname}
                        </span>
                        {host.isSupabase && (
                          <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full bg-emerald-600 text-white">
                            Primary Database
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-zinc-500 mt-0.5">
                        Avg Latency: <strong className="font-mono text-zinc-800">{host.avgDurationMs} ms</strong> &bull; Volume Share: <strong className="font-mono text-zinc-800">{host.percentage}%</strong>
                      </div>
                    </div>
                  </div>

                  {/* Status Breakdown Pills */}
                  <div className="flex items-center gap-2 text-xs font-mono self-start sm:self-auto">
                    <span className="px-2.5 py-1 rounded-lg bg-emerald-100/80 text-emerald-800 font-bold">
                      2xx: {host.statusBreakdown["2xx"].toLocaleString()}
                    </span>
                    {host.statusBreakdown["4xx"] > 0 && (
                      <span className="px-2.5 py-1 rounded-lg bg-amber-100/80 text-amber-800 font-bold">
                        4xx: {host.statusBreakdown["4xx"].toLocaleString()}
                      </span>
                    )}
                    {host.statusBreakdown["5xx"] > 0 && (
                      <span className="px-2.5 py-1 rounded-lg bg-rose-100/80 text-rose-800 font-bold">
                        5xx: {host.statusBreakdown["5xx"].toLocaleString()}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ----------------------------------------------------------------- */}
      {/* PANEL C: CPU PERFORMANCE MONITORING */}
      {/* ----------------------------------------------------------------- */}
      {activeTab === "performance" && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h4 className="font-heading font-black text-base text-[#2C1710]">
                CPU Execution Duration
              </h4>
              <p className="text-xs text-zinc-500">
                Milliseconds of CPU time consumed per request. Cloudflare Free tier allows up to 50ms CPU time.
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs font-mono">
              <span className="text-zinc-500">Median:</span>
              <span className="font-bold text-purple-600 bg-purple-50 px-2 py-0.5 rounded-lg border border-purple-200">
                {metrics.medianCpuTimeMs} ms
              </span>
            </div>
          </div>

          <div className="h-64 w-full bg-[#121118] rounded-2xl p-4 border border-zinc-800 shadow-inner">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={timeline} margin={{ top: 10, right: 10, left: -15, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#27272a" strokeOpacity={0.5} />
                <XAxis dataKey="label" tick={{ fill: "#71717a", fontSize: 10 }} tickLine={false} axisLine={false} />
                <YAxis tick={{ fill: "#71717a", fontSize: 10 }} tickLine={false} axisLine={false} />
                <Tooltip
                  cursor={{ stroke: "#a855f7", strokeWidth: 1, strokeDasharray: "4 4" }}
                  content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    const p = payload[0].payload as WorkerTimeSeriesPoint;
                    return (
                      <div className="bg-zinc-900 border border-zinc-700 text-white rounded-xl p-3 text-xs shadow-xl space-y-1">
                        <div className="text-zinc-400 font-bold">{p.label}</div>
                        <div className="text-purple-400 font-extrabold text-sm">
                          {p.cpuTimeP50} ms Median CPU
                        </div>
                        <div className="text-zinc-400 text-[11px]">
                          Total Duration: {p.durationP50} ms
                        </div>
                      </div>
                    );
                  }}
                />
                <Line
                  type="linear"
                  dataKey="cpuTimeP50"
                  stroke="#a855f7"
                  strokeWidth={2.5}
                  dot={{ r: 2.5, fill: "#a855f7", stroke: "#121118", strokeWidth: 1 }}
                  activeDot={{ r: 5, fill: "#ffffff", stroke: "#a855f7", strokeWidth: 2 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* ----------------------------------------------------------------- */}
      {/* PANEL D: ERROR TELEMETRY */}
      {/* ----------------------------------------------------------------- */}
      {activeTab === "errors" && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h4 className="font-heading font-black text-base text-[#2C1710]">
                Worker Error Monitoring
              </h4>
              <p className="text-xs text-zinc-500">
                Unhandled exceptions, worker script execution errors, and edge timeouts.
              </p>
            </div>
            <div className="text-xs font-mono font-bold text-zinc-600 bg-zinc-100 px-3 py-1 rounded-xl">
              Total Errors: {metrics.totalErrors} ({metrics.errorRate}%)
            </div>
          </div>

          {metrics.totalErrors === 0 ? (
            <div className="bg-emerald-50/60 border border-emerald-200/80 rounded-2xl p-6 text-center space-y-2">
              <CheckCircle2 size={32} className="text-emerald-600 mx-auto" />
              <h5 className="font-heading font-black text-sm text-emerald-950">
                Zero Worker Errors Detected
              </h5>
              <p className="text-xs text-emerald-800">
                100% of incoming edge requests and subrequests were handled successfully without runtime exceptions.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 text-xs text-rose-900 flex items-start gap-3">
                <AlertTriangle size={18} className="text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold">Elevated Error Rate Alert</div>
                  <p className="text-rose-800 mt-0.5">
                    {metrics.totalErrors} errors were recorded during the selected window. Please inspect Cloudflare Logs for stack traces.
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ----------------------------------------------------------------- */}
      {/* PANEL F: TELEMETRY ALERTS & SYSTEM STATUS */}
      {/* ----------------------------------------------------------------- */}
      <div className="space-y-3 pt-2">
        <h4 className="font-heading font-extrabold text-sm text-[#2C1710] flex items-center gap-2">
          <ShieldAlert size={16} className="text-[#CA340A]" />
          <span>Active Telemetry Alerts &amp; Advisories</span>
        </h4>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {alerts.map((al) => (
            <div
              key={al.id}
              className={`p-4 rounded-2xl border text-xs space-y-1.5 ${
                al.severity === "critical"
                  ? "bg-rose-50/70 border-rose-200 text-rose-950"
                  : al.severity === "warning"
                  ? "bg-amber-50/70 border-amber-200 text-amber-950"
                  : "bg-emerald-50/50 border-emerald-200 text-emerald-950"
              }`}
            >
              <div className="flex items-center justify-between font-bold">
                <div className="flex items-center gap-1.5">
                  {al.severity === "critical" ? (
                    <AlertTriangle size={14} className="text-rose-600" />
                  ) : al.severity === "warning" ? (
                    <AlertTriangle size={14} className="text-amber-600" />
                  ) : (
                    <CheckCircle2 size={14} className="text-emerald-600" />
                  )}
                  <span>{al.title}</span>
                </div>
                <span className="text-[10px] font-mono text-zinc-400">
                  {new Date(al.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
              </div>
              <p className="text-[11px] leading-relaxed text-zinc-600">{al.message}</p>
            </div>
          ))}
        </div>
      </div>

      {/* ----------------------------------------------------------------- */}
      {/* PANEL G: ARCHITECTURE DISTINCTION VISUALIZER */}
      {/* ----------------------------------------------------------------- */}
      <div className="bg-[#faf9f5] border border-black/5 rounded-2xl p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Layers size={16} className="text-zinc-700" />
          <h4 className="font-heading font-extrabold text-sm text-[#2C1710]">
            Spiral Cafe Edge Traffic Flow Architecture
          </h4>
        </div>
        <p className="text-xs text-zinc-500">
          Independent routing paths ensure local counter printing and offline hardware operations never count against your Cloudflare request limits.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 text-xs">
          <div className="bg-white p-3.5 rounded-xl border border-zinc-200/80 space-y-1.5">
            <div className="flex items-center gap-2 font-bold text-[#CA340A]">
              <Zap size={14} />
              <span>1. Cloudflare Edge</span>
            </div>
            <p className="text-[11px] text-zinc-600">
              User web navigation &amp; API routes. Counted in Workers Invocations.
            </p>
          </div>

          <div className="bg-white p-3.5 rounded-xl border border-zinc-200/80 space-y-1.5">
            <div className="flex items-center gap-2 font-bold text-sky-700">
              <Database size={14} />
              <span>2. Supabase Outbound</span>
            </div>
            <p className="text-[11px] text-zinc-600">
              Worker-to-Postgres fetch calls. Counted in Subrequests.
            </p>
          </div>

          <div className="bg-white p-3.5 rounded-xl border border-zinc-200/80 space-y-1.5">
            <div className="flex items-center gap-2 font-bold text-emerald-700">
              <Printer size={14} />
              <span>3. Local USB Printer</span>
            </div>
            <p className="text-[11px] text-zinc-600">
              127.0.0.1:4318 offline TCP. <strong>0% Cloudflare traffic</strong>.
            </p>
          </div>
        </div>
      </div>

      {/* Footer Info */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-zinc-400 border-t border-zinc-100 pt-4">
        <div>
          Account ID: <span className="font-mono text-zinc-600">{data?.accountId}</span> &bull; Source: Cloudflare GraphQL API
        </div>
        <div>
          Last updated: {data?.dataRetrievedAt ? new Date(data.dataRetrievedAt).toLocaleTimeString() : "Just now"}
        </div>
      </div>
    </div>
  );
}
