CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`institution` text NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`mask` text,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `balance_anchors` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`account_id` text NOT NULL,
	`balance_cents` integer NOT NULL,
	`anchored_at` text NOT NULL,
	`source` text NOT NULL,
	`note` text,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `balance_anchors_account_anchored_idx` ON `balance_anchors` (`account_id`,`anchored_at`);--> statement-breakpoint
CREATE TABLE `categories` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`color` text NOT NULL,
	`icon` text
);
--> statement-breakpoint
CREATE TABLE `merchant_rules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`institution` text,
	`match_type` text DEFAULT 'contains' NOT NULL,
	`pattern` text NOT NULL,
	`clean_name` text NOT NULL,
	`category_id` text NOT NULL,
	`is_transfer` integer DEFAULT 0 NOT NULL,
	`priority` integer DEFAULT 100 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `raw_emails` (
	`id` text PRIMARY KEY NOT NULL,
	`imap_uid` integer,
	`from_address` text NOT NULL,
	`subject` text NOT NULL,
	`received_at` text NOT NULL,
	`body_text` text NOT NULL,
	`institution` text,
	`parse_status` text NOT NULL,
	`parse_error` text,
	`processed_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `raw_emails_parse_status_idx` ON `raw_emails` (`parse_status`);--> statement-breakpoint
CREATE TABLE `sync_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`source` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`status` text NOT NULL,
	`emails_scanned` integer DEFAULT 0 NOT NULL,
	`txns_inserted` integer DEFAULT 0 NOT NULL,
	`txns_reconciled` integer DEFAULT 0 NOT NULL,
	`last_imap_uid` integer,
	`error_message` text
);
--> statement-breakpoint
CREATE TABLE `transactions` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`occurred_at` text NOT NULL,
	`posted_at` text,
	`amount_cents` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`alert_type` text,
	`is_transfer` integer DEFAULT 0 NOT NULL,
	`transfer_pair_id` text,
	`raw_source` text NOT NULL,
	`raw_fingerprint` text NOT NULL,
	`raw_description` text NOT NULL,
	`clean_name` text,
	`category_id` text,
	`notes` text,
	`ai_confidence` real,
	`categorized_by` text DEFAULT 'unassigned' NOT NULL,
	`needs_review` integer DEFAULT 1 NOT NULL,
	`raw_email_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`raw_email_id`) REFERENCES `raw_emails`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `transactions_raw_fingerprint_unique` ON `transactions` (`raw_fingerprint`);--> statement-breakpoint
CREATE INDEX `transactions_account_occurred_idx` ON `transactions` (`account_id`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `transactions_needs_review_idx` ON `transactions` (`needs_review`);--> statement-breakpoint
CREATE INDEX `transactions_transfer_pair_idx` ON `transactions` (`transfer_pair_id`);