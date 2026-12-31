import { CronExpressionParser } from "cron-parser";
import { AppDatabaseError } from "../app-database/config.js";
export function nextJobTime(
  schedule: unknown,
  timeZone: unknown,
  after = new Date(),
) {
  if (
    typeof schedule !== "string" ||
    schedule.length > 100 ||
    schedule.trim().split(/\s+/).length !== 5 ||
    /[^0-9A-Za-z*?,/#\s-]/.test(schedule) ||
    /\bH\b/i.test(schedule) ||
    typeof timeZone !== "string" ||
    timeZone.length > 60
  )
    throw new AppDatabaseError(
      "Use a five-field cron schedule (at most once per minute) and an IANA time zone.",
    );
  try {
    new Intl.DateTimeFormat("en", { timeZone }).format(after);
    return CronExpressionParser.parse(`0 ${schedule}`, {
      currentDate: after,
      tz: timeZone,
      endDate: new Date(after.getTime() + 5 * 366 * 86400000),
    })
      .next()
      .toDate();
  } catch {
    throw new AppDatabaseError(
      "This schedule or IANA time zone is invalid, or has no occurrence within five years.",
    );
  }
}
