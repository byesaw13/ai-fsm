/** Shadow phone rows stay in location_events for comparison. They are not the live track. */
export function liveTrackPointsSql(columns: string): string {
  return `SELECT ${columns}
    FROM location_events
    WHERE account_id = $1
      AND latitude IS NOT NULL
      AND longitude IS NOT NULL
      AND occurred_at >= $2::timestamptz
      AND occurred_at <= $3::timestamptz
      AND COALESCE(external_id, '') NOT LIKE 'shadow:%'
    ORDER BY occurred_at ASC`;
}
