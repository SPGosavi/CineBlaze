import { MediaGridSkeleton, Skeleton } from "@/components/ui/Skeleton";

export default function PersonLoading() {
  return (
    <div className="space-y-12 pb-20 md:pb-10" aria-busy="true">
      <div className="grid items-start gap-8 md:grid-cols-[minmax(0,220px)_1fr]">
        <Skeleton className="mx-auto aspect-2/3 w-40 rounded-[min(2vw,28px)] sm:w-48 md:w-full" />
        <div className="space-y-4">
          <Skeleton className="h-3 w-32" />
          <Skeleton className="h-10 w-72" />
          <Skeleton className="h-4 w-56" />
          <Skeleton className="h-4 w-full max-w-xl" />
          <Skeleton className="h-4 w-full max-w-lg" />
        </div>
      </div>
      <MediaGridSkeleton count={10} />
    </div>
  );
}
