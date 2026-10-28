import React from 'react';

export interface StatTileProps {
  label: string;
  value: string | number;
  subtext?: string;
  icon?: React.ReactNode;
  trend?: {
    value: string;
    isPositive?: boolean;
  };
  accentColor?: 'indigo' | 'emerald' | 'amber' | 'rose' | 'sky';
  className?: string;
  onClick?: () => void;
}

export function StatTile({
  label,
  value,
  subtext,
  icon,
  trend,
  accentColor = 'indigo',
  className = '',
  onClick,
}: StatTileProps) {
  return (
    <div
      className={`stat-tile stat-tile-${accentColor} ${onClick ? 'stat-tile-clickable' : ''} ${className}`.trim()}
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
    >
      <div className="stat-tile-top">
        <span className="stat-tile-label">{label}</span>
        {icon && <div className="stat-tile-icon-box">{icon}</div>}
      </div>
      <div className="stat-tile-main">
        <div className="stat-tile-value">{value}</div>
        {(trend || subtext) && (
          <div className="stat-tile-footer">
            {trend && (
              <span className={`stat-trend ${trend.isPositive ? 'trend-positive' : 'trend-negative'}`}>
                {trend.isPositive ? '↑' : '↓'} {trend.value}
              </span>
            )}
            {subtext && <span className="stat-tile-subtext">{subtext}</span>}
          </div>
        )}
      </div>
    </div>
  );
}

export default StatTile;
