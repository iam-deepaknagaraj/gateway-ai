import { useRef, type ComponentProps, type ReactNode } from "react"
import { Button } from "@/components/ui/button"

/** A button that opens the file dialog. The raw file input lives here, in the ui folder, so pages never use one. */
export function FilePicker({ accept, multiple, onFiles, children, ...props }: Omit<ComponentProps<typeof Button>, "onClick"> & { accept?: string; multiple?: boolean; onFiles: (files: File[]) => void; children: ReactNode }) {
  const ref = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={ref}
        type="file"
        className="hidden"
        accept={accept}
        multiple={multiple}
        tabIndex={-1}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = "" // allow picking the same file again
          if (files.length) onFiles(files)
        }}
      />
      <Button {...props} onClick={() => ref.current?.click()}>
        {children}
      </Button>
    </>
  )
}
