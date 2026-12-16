import { Drawer } from "@base-ui/react/drawer"
import { cn } from "cn"
import { XIcon } from "lucide-react"
import { useRef } from "react"

import { Button } from "@/components/ui/button"

// One glide for opening and closing; while a finger is dragging there is no delay at all.
const GLIDE = "duration-[380ms] ease-[cubic-bezier(0.32,0.72,0,1)] data-swiping:duration-0 motion-reduce:duration-0"

/**
 * A panel that swipes in from the left over a dimmed page. It follows the finger: swipe right from the screen's
 * edge to open it, swipe left on it to close it.
 */
function Sheet({ open, onOpenChange, title, children, className, edgeClassName }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; children: React.ReactNode; className?: string; edgeClassName?: string }) {
  const panel = useRef<HTMLDivElement>(null)
  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange} swipeDirection="left">
      <Drawer.SwipeArea className={cn("fixed bottom-0 left-0 z-40 w-4", edgeClassName)} />
      <Drawer.Portal>
        <Drawer.Backdrop className={cn("fixed inset-0 z-50 bg-black/55 opacity-[calc(1-var(--drawer-swipe-progress))] transition-opacity data-starting-style:opacity-0 data-ending-style:opacity-0", GLIDE)} />
        <Drawer.Viewport className="fixed inset-0 z-50 flex justify-start">
          <Drawer.Popup
            ref={panel}
            initialFocus={panel}
            data-slot="sheet-content"
            className={cn(
              "relative flex h-full w-72 max-w-[85vw] flex-col rounded-r-2xl border-r border-sidebar-border bg-popover text-popover-foreground shadow-2xl outline-none",
              "[transform:translateX(var(--drawer-swipe-movement-x))] transition-transform data-starting-style:[transform:translateX(-100%)] data-ending-style:[transform:translateX(-100%)]",
              GLIDE,
              className
            )}
          >
            <Drawer.Title className="sr-only">{title}</Drawer.Title>
            {children}
            <Drawer.Close render={<Button variant="ghost" size="icon-sm" className="absolute top-3.5 right-3 rounded-full" />}>
              <XIcon />
              <span className="sr-only">Close</span>
            </Drawer.Close>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  )
}

export { Sheet }
