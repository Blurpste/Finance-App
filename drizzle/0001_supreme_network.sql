CREATE TABLE `reconciled_fingerprints` (
	`raw_fingerprint` text PRIMARY KEY NOT NULL,
	`target_transaction_id` text NOT NULL,
	`merged_at` text NOT NULL,
	FOREIGN KEY (`target_transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE cascade
);
