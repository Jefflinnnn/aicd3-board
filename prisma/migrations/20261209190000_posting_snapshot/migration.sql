-- A PDF of each posting's page, taken by the PC (scraper/snapshot.py) while it is live and kept after the posting is
-- gone. The file lives in Vercel Blob (private); this row says where. No foreign key: it must outlive the posting.
CREATE TABLE "Snapshot" (
    "postingId" TEXT NOT NULL,
    "pathname" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "takenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "url" TEXT NOT NULL DEFAULT '',
    CONSTRAINT "Snapshot_pkey" PRIMARY KEY ("postingId")
);
