//! Read-only retention previews for exam data. Nothing here deletes or changes a row.
//!
//! `api retention-preview scratch <days>` counts saved scratch work that a retention period of
//! `<days>` whole days would cover, so an operator can see the effect of a schedule before any
//! removal is decided (see docs/SECURITY.md §4).
//!
//! Eligibility rule for scratch content: the attempt is terminal (`submitted` or `expired`) and
//! the later of its closure time and the last scratch update is more than `<days>` days ago. The
//! closure time is `submitted_at`, or the deadline when a terminal attempt has no submission time.
//! An attempt that is still in progress, or one reopened by an examiner, never qualifies.

use anyhow::{Context, bail};
use sqlx::PgPool;

/// The longest period accepted: one hundred years.
const MAX_DAYS: i32 = 36_500;

/// Aggregate counts only, so the output never identifies an attempt or a candidate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScratchPreview {
    pub days: i32,
    pub saved: i64,
    pub terminal: i64,
    pub eligible: i64,
}

impl std::fmt::Display for ScratchPreview {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "scratch: {} saved, {} on closed attempts, {} older than {} days after closure and last edit",
            self.saved, self.terminal, self.eligible, self.days
        )
    }
}

/// Parses a retention period given as a whole number of days, such as `365` or `365d`.
pub fn parse_days(input: &str) -> anyhow::Result<i32> {
    let digits = input.trim().strip_suffix('d').unwrap_or(input.trim());
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        bail!("Retention period must be a whole number of days, such as 365 or 365d");
    }
    let days: i32 = digits
        .parse()
        .ok()
        .filter(|days| (1..=MAX_DAYS).contains(days))
        .with_context(|| format!("Retention period must be between 1 and {MAX_DAYS} days"))?;
    Ok(days)
}

/// Counts scratch documents and those the period would cover, inside a read-only transaction.
pub async fn preview_scratch(db: &PgPool, days: i32) -> anyhow::Result<ScratchPreview> {
    let mut tx = db.begin().await?;
    sqlx::query("set transaction read only")
        .execute(&mut *tx)
        .await?;
    let (saved, terminal, eligible): (i64, i64, i64) = sqlx::query_as(
        "select count(*), \
                count(*) filter (where a.status in ('submitted', 'expired')), \
                count(*) filter (where a.status in ('submitted', 'expired') \
                  and greatest(coalesce(a.submitted_at, a.deadline_at), s.updated_at) \
                      < now() - make_interval(days => $1)) \
         from attempt_scratch s join attempts a on a.id = s.attempt_id",
    )
    .bind(days)
    .fetch_one(&mut *tx)
    .await?;
    tx.rollback().await?;
    Ok(ScratchPreview {
        days,
        saved,
        terminal,
        eligible,
    })
}

/// Runs `retention-preview <class> <days>` with the arguments after the command name.
pub async fn run_preview(db: &PgPool, args: &[String]) -> anyhow::Result<String> {
    let (class, days) = parse_args(args)?;
    match class {
        DataClass::Scratch => Ok(preview_scratch(db, days).await?.to_string()),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DataClass {
    Scratch,
}

/// Validates the arguments before any database work, so a bad period fails fast.
pub fn parse_args(args: &[String]) -> anyhow::Result<(DataClass, i32)> {
    let [class, days] = args else {
        bail!("Usage: api retention-preview scratch <days>");
    };
    let class = match class.as_str() {
        "scratch" => DataClass::Scratch,
        other => bail!("Unknown data class: {other} (supported: scratch)"),
    };
    Ok((class, parse_days(days)?))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[test]
    fn accepts_whole_days_with_an_optional_suffix() {
        assert_eq!(parse_days("365").unwrap(), 365);
        assert_eq!(parse_days("30d").unwrap(), 30);
        assert_eq!(parse_days("1").unwrap(), 1);
        assert_eq!(parse_days("36500").unwrap(), 36_500);
    }

    #[test]
    fn rejects_invalid_periods() {
        for input in [
            "",
            "d",
            "0",
            "0d",
            "-5",
            "+5",
            "1.5",
            "1y",
            "36501",
            "99999999999",
            "10 days",
            "abc",
        ] {
            assert!(parse_days(input).is_err(), "{input:?} should be rejected");
        }
    }

    #[test]
    fn validates_the_command_arguments() {
        assert_eq!(
            parse_args(&args(&["scratch", "90"])).unwrap(),
            (DataClass::Scratch, 90)
        );
        assert!(parse_args(&args(&[])).is_err());
        assert!(parse_args(&args(&["scratch"])).is_err());
        assert!(parse_args(&args(&["answers", "90"])).is_err());
        assert!(parse_args(&args(&["scratch", "0"])).is_err());
        assert!(parse_args(&args(&["scratch", "90", "extra"])).is_err());
    }

    /// Fingerprint of every scratch row and its attempt, to prove a preview changes nothing.
    async fn snapshot(db: &PgPool) -> Vec<(String, String, String)> {
        sqlx::query_as(
            "select s.attempt_id::text, s.content::text || '@' || s.updated_at::text, \
                    a.status || '@' || coalesce(a.submitted_at::text, '') \
             from attempt_scratch s join attempts a on a.id = s.attempt_id order by 1",
        )
        .fetch_all(db)
        .await
        .unwrap()
    }

    #[sqlx::test(
        migrations = "../../migrations",
        fixtures("../fixtures/scratch_retention.sql")
    )]
    async fn only_old_closed_attempts_qualify(db: PgPool) {
        let before = snapshot(&db).await;
        assert_eq!(before.len(), 5);

        let preview = preview_scratch(&db, 90).await.unwrap();
        assert_eq!(
            preview,
            ScratchPreview {
                days: 90,
                saved: 5,
                terminal: 4,
                eligible: 2,
            }
        );
        // Run twice: same answer, and every record is still there unchanged.
        assert_eq!(preview_scratch(&db, 90).await.unwrap(), preview);
        assert_eq!(snapshot(&db).await, before);
    }

    #[sqlx::test(
        migrations = "../../migrations",
        fixtures("../fixtures/scratch_retention.sql")
    )]
    async fn the_period_moves_the_cutoff(db: PgPool) {
        // Every closed fixture is at least 10 days past closure and edit.
        assert_eq!(preview_scratch(&db, 5).await.unwrap().eligible, 4);
        // Nothing is two years old.
        assert_eq!(preview_scratch(&db, 730).await.unwrap().eligible, 0);
    }

    #[sqlx::test(
        migrations = "../../migrations",
        fixtures("../fixtures/scratch_retention.sql")
    )]
    async fn the_command_reports_aggregate_counts_only(db: PgPool) {
        let output = run_preview(&db, &args(&["scratch", "90d"])).await.unwrap();
        assert_eq!(
            output,
            "scratch: 5 saved, 4 on closed attempts, 2 older than 90 days after closure and last edit"
        );
        assert!(!output.contains('-'), "no identifiers in the output");
        assert!(run_preview(&db, &args(&["scratch", "0"])).await.is_err());
        assert_eq!(snapshot(&db).await.len(), 5);
    }
}
