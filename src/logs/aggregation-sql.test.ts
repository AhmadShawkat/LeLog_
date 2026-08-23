import { describe, expect, it } from 'vitest';
import { buildAggregationQuery } from './aggregation-sql.js';

describe('buildAggregationQuery', () => {
  it('reuses parameterized filters and groups into ascending UTC buckets', () => {
    const query = buildAggregationQuery({
      service: "api' OR true --",
      level: 'error',
      since: '2026-08-01T00:00:00Z',
      until: '2026-09-01T00:00:00Z',
      attributes: [{ key: 'region', value: "west' OR true --" }],
      q: '100%_done\\now',
      bucket: '5m',
      groupBy: 'service',
    });

    expect(query.text).toContain('service = $1');
    expect(query.text).toContain('level = $2');
    expect(query.text).toContain('event_timestamp >= $3::timestamptz');
    expect(query.text).toContain('event_timestamp < $4::timestamptz');
    expect(query.text).toContain('attributes_text @> $5::hstore');
    expect(query.text).toContain("message ILIKE '%' || $6 || '%'");
    expect(query.text).toContain('$7::interval');
    expect(query.text).toContain('service AS group_value');
    expect(query.text).toContain(
      'ORDER BY bucket_timestamp ASC, group_value ASC NULLS FIRST',
    );
    expect(query.text).not.toContain("api' OR true --");
    expect(query.values).toEqual([
      "api' OR true --",
      'error',
      '2026-08-01T00:00:00Z',
      '2026-09-01T00:00:00Z',
      '"region"=>"west\' OR true --"',
      '100\\%\\_done\\\\now',
      '5 minutes',
    ]);
  });

  it('uses only rollups for minute-aligned bounds', () => {
    const query = buildAggregationQuery({
      since: '2026-08-01T00:00:00Z',
      until: '2026-08-02T00:00:00Z',
      attributes: [],
      bucket: '1h',
    });

    expect(query.text).toContain('NULL::text AS group_value');
    expect(query.text).toContain('FROM log_minute_aggregates');
    expect(query.text).toContain('first_full_minute');
    expect(query.text).toContain('last_full_minute');
    expect(query.text).not.toContain('FROM logs');
    expect(query.text).not.toContain('UNION ALL');
    expect(query.text).not.toContain('generate_series');
    expect(query.values).toEqual([
      '2026-08-01T00:00:00Z',
      '2026-08-02T00:00:00Z',
      '1 hour',
    ]);
  });

  it('parameterizes service and level on rollups and both narrow edge reads', () => {
    const query = buildAggregationQuery({
      service: "api' OR true --",
      level: 'warn',
      since: '2026-08-01T00:00:30Z',
      until: '2026-08-01T01:00:30Z',
      attributes: [],
      bucket: '5m',
      groupBy: 'level',
    });

    expect(query.text.match(/service = \$4/g)).toHaveLength(3);
    expect(query.text.match(/level = \$5/g)).toHaveLength(3);
    expect(query.text.match(/UNION ALL/g)).toHaveLength(2);
    expect(query.text).toContain(
      'event_timestamp < LEAST(until, first_full_minute)',
    );
    expect(query.text).toContain(
      'event_timestamp >= GREATEST(since, last_full_minute)',
    );
    expect(query.text).not.toContain('OR event_timestamp');
    expect(query.text).toContain('level AS group_value');
    expect(query.text).not.toContain("api' OR true --");
    expect(query.values).toEqual([
      '2026-08-01T00:00:30Z',
      '2026-08-01T01:00:30Z',
      '5 minutes',
      "api' OR true --",
      'warn',
    ]);
  });

  it('reads only the leading raw edge when until is minute-aligned', () => {
    const query = buildAggregationQuery({
      since: '2026-08-01T00:00:00.000001Z',
      until: '2026-08-01T01:00:00Z',
      attributes: [],
      bucket: '1m',
    });

    expect(query.text.match(/UNION ALL/g)).toHaveLength(1);
    expect(query.text).toContain(
      'event_timestamp < LEAST(until, first_full_minute)',
    );
    expect(query.text).not.toContain(
      'event_timestamp >= GREATEST(since, last_full_minute)',
    );
  });

  it('reads only the trailing raw edge when since is minute-aligned', () => {
    const query = buildAggregationQuery({
      since: '2026-08-01T00:00:00Z',
      until: '2026-08-01T01:00:00.000001Z',
      attributes: [],
      bucket: '1m',
    });

    expect(query.text.match(/UNION ALL/g)).toHaveLength(1);
    expect(query.text).not.toContain(
      'event_timestamp < LEAST(until, first_full_minute)',
    );
    expect(query.text).toContain(
      'event_timestamp >= GREATEST(since, last_full_minute)',
    );
  });

  it('does not double count when both partial bounds share a minute', () => {
    const query = buildAggregationQuery({
      since: '2026-08-01T00:00:15Z',
      until: '2026-08-01T00:00:45Z',
      attributes: [],
      bucket: '1m',
    });

    expect(query.text.match(/UNION ALL/g)).toHaveLength(1);
    expect(query.text).toContain(
      'event_timestamp < LEAST(until, first_full_minute)',
    );
    expect(query.text).not.toContain(
      'event_timestamp >= GREATEST(since, last_full_minute)',
    );
  });
});
