import { MediaGridSkeleton, Skeleton } from "@/components/ui/Skeleton";

export default function GenreLoading() {
  return (
    <div className="space-y-8 pb-20 md:pb-8" aria-busy="true">
      <div className="space-y-3">
        <Skeleton className="h-3 w-40" />
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-4 w-full max-w-md" />
      </div>
      <Skeleton className="h-36 w-full rounded-well" />
      <MediaGridSkeleton count={20} />
    </div>
  );
}
