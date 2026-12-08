CREATE TYPE "PlatformaTestBookingIssue" AS ENUM ('RESPONSE_UNKNOWN', 'REJECTED', 'NOT_BOOKED');

ALTER TABLE "PlatformaTestDeliveryQuote" ADD COLUMN "bookingFaults" JSONB;
ALTER TABLE "PlatformaDeliveryTrip" ADD COLUMN "bookingIssue" "PlatformaTestBookingIssue";
