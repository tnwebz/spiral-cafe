/**
 * Cloudflare Workers Analytics & Telemetry Types
 */

export interface WorkerTimeSeriesPoint {
  timestamp: string; // ISO or hour label
  label: string;
  requests: number;
  errors: number;
  subrequests: number;
  cpuTimeP50: number; // in microseconds or ms
  durationP50: number; // in ms
  requestsPerSecond: number;
}

export interface SubrequestHostStat {
  hostname: string;
  isSupabase: boolean;
  requests: number;
  percentage: number;
  avgDurationMs: number;
  statusBreakdown: {
    "2xx": number;
    "3xx": number;
    "4xx": number;
    "5xx": number;
  };
}

export interface DeploymentVersionStat {
  versionId: string;
  scriptName: string;
  deploymentTime?: string;
  invocations: number;
  errors: number;
  errorRate: number;
  cpuMedianMs: number;
}

export interface WorkerMetricSummary {
  totalInvocations: number;
  totalSubrequests: number;
  staticAssetRequests: number;
  assetCacheHitRate: number; // 0 to 100%
  totalErrors: number;
  errorRate: number; // 0 to 100%
  requestsPerSecond: number;
  medianCpuTimeMs: number;
  p75CpuTimeMs: number;
  p99CpuTimeMs: number;
  medianDurationMs: number;
}

export interface QuotaUsageInfo {
  planName: string; // e.g. "Cloudflare Workers Free Plan"
  dailyAllowanceRequests: number; // 100,000 for Free plan
  requestsToday: number;
  percentageUsed: number;
  remainingRequests: number;
  isWarning: boolean; // >= 70%
  isCritical: boolean; // >= 90%
  resetsAtUtc: string; // Next 00:00 UTC
  timeUntilReset: string;
  observabilityEventsUsed?: number;
  observabilityAllowance?: number;
}

export interface WorkerTelemetryAlert {
  id: string;
  severity: "info" | "warning" | "critical";
  title: string;
  message: string;
  timestamp: string;
  affectedWorker: string;
  metric?: string;
  threshold?: string;
}

export interface WorkerMonitoringData {
  success: boolean;
  configured: boolean;
  accountId?: string;
  selectedWorker: string; // "spiral-cafe2" | "spiral-cafe" | "spiral-cafe-app" | "all"
  period: string; // "1h" | "6h" | "24h" | "7d" | "30d" | "custom"
  timeRange: {
    start: string;
    end: string;
  };
  metrics: WorkerMetricSummary;
  previousPeriodMetrics?: WorkerMetricSummary;
  timeline: WorkerTimeSeriesPoint[];
  subrequests: SubrequestHostStat[];
  deployments: DeploymentVersionStat[];
  quota: QuotaUsageInfo;
  alerts: WorkerTelemetryAlert[];
  availableWorkers: Array<{ id: string; name: string; isPrimary: boolean }>;
  dataRetrievedAt: string;
  isLiveApiData: boolean;
  missingConfig?: string[];
  setupInstructions?: {
    accountId: string;
    requiredPermissions: string[];
    envVariables: string[];
  };
  error?: string;
}
