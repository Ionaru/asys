-- SPDX-License-Identifier: EUPL-1.2
-- No backfill: a row without a level reads as Normal or Low from "important", which the previous
-- release keeps writing during a deploy and after a rollback.
CREATE TYPE "importance" AS ENUM('high', 'normal', 'low');--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "importance" "importance";