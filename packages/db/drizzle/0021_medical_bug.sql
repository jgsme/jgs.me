CREATE TABLE `advent_calendar` (
	`year` integer PRIMARY KEY NOT NULL,
	`startDay` integer NOT NULL,
	`endDay` integer NOT NULL,
	`updated` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `advent` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`pageID` integer NOT NULL,
	`year` integer NOT NULL,
	`day` integer NOT NULL,
	`created` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`pageID`) REFERENCES `page`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `advent_page_id_unique` ON `advent` (`pageID`);--> statement-breakpoint
CREATE UNIQUE INDEX `advent_year_day_unique` ON `advent` (`year`,`day`);