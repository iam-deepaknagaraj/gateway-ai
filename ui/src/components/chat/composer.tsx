import { ArrowUp, Paperclip, Square, X } from "lucide-react"
import { useEffect, useRef, useState, type DragEvent } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { FilePicker } from "@/components/ui/file-picker"
import { Textarea } from "@/components/ui/textarea"
import { imageToDataUrl } from "@/lib/chat-store"
import { cn } from "@/lib/utils"

export const MAX_IMAGES = 5

/** ChatGPT-style input: grows with the text, Enter sends, Shift+Enter adds a line, up to 5 images by button, paste or drop. */
export function Composer({ disabled, busy, onSend, onStop, placeholder }: { disabled: boolean; busy: boolean; onSend: (text: string, images: string[]) => void; onStop: () => void; placeholder: string }) {
  const [text, setText] = useState("")
  const [images, setImages] = useState<string[]>([])
  const [drag, setDrag] = useState(false)
  const [loading, setLoading] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`
  }, [text])

  async function addFiles(files: File[]) {
    const pics = files.filter((f) => f.type.startsWith("image/"))
    if (pics.length < files.length) toast.error("Only images can be attached")
    const room = MAX_IMAGES - images.length
    if (pics.length > room) toast.error(`You can attach up to ${MAX_IMAGES} images`)
    if (room <= 0 || !pics.length) return
    setLoading(true)
    try {
      const done = await Promise.all(pics.slice(0, room).map((f) => imageToDataUrl(f)))
      setImages((cur) => [...cur, ...done].slice(0, MAX_IMAGES))
    } catch {
      toast.error("Could not read that image")
    } finally {
      setLoading(false)
    }
  }

  const canSend = !disabled && !busy && !loading && (text.trim().length > 0 || images.length > 0)
  const submit = () => {
    if (!canSend) return
    onSend(text.trim(), images)
    setText("")
    setImages([])
  }
  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDrag(false)
    void addFiles(Array.from(e.dataTransfer.files))
  }

  return (
    <div
      className={cn("rounded-3xl border bg-muted/30 p-2 shadow-sm transition-colors focus-within:border-ring/60", drag && "border-primary bg-primary/5")}
      onDragOver={(e) => {
        e.preventDefault()
        setDrag(true)
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={onDrop}
    >
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2 px-2 pt-2 pb-1">
          {images.map((src, i) => (
            <div key={i} className="group relative">
              <img src={src} alt={`Attachment ${i + 1}`} className="size-16 rounded-xl border object-cover" />
              <Button variant="secondary" size="icon-xs" className="absolute -top-1.5 -right-1.5 size-5 rounded-full border shadow" aria-label={`Remove image ${i + 1}`} onClick={() => setImages(images.filter((_, x) => x !== i))}>
                <X />
              </Button>
            </div>
          ))}
        </div>
      )}
      <Textarea
        ref={area}
        aria-label="Message"
        rows={1}
        value={text}
        disabled={disabled}
        placeholder={placeholder}
        className="max-h-[200px] min-h-10 resize-none border-0 bg-transparent px-3 py-2 text-[15px] shadow-none focus-visible:ring-0 dark:bg-transparent"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            submit()
          }
        }}
        onPaste={(e) => {
          const files = Array.from(e.clipboardData.files)
          if (files.length) {
            e.preventDefault()
            void addFiles(files)
          }
        }}
      />
      <div className="flex items-center justify-between px-1 pt-1">
        <div className="flex items-center gap-2">
          <FilePicker variant="ghost" size="icon" accept="image/*" multiple disabled={disabled || images.length >= MAX_IMAGES} onFiles={(f) => void addFiles(f)} aria-label="Attach images" title={`Attach images (${images.length}/${MAX_IMAGES})`}>
            <Paperclip />
          </FilePicker>
          {images.length > 0 && <span className="text-xs text-muted-foreground tabular-nums">{images.length}/{MAX_IMAGES} images</span>}
        </div>
        {busy ? (
          <Button size="icon" className="rounded-full" aria-label="Stop generating" onClick={onStop}>
            <Square className="fill-current" />
          </Button>
        ) : (
          <Button size="icon" className="rounded-full" aria-label="Send message" disabled={!canSend} onClick={submit}>
            <ArrowUp />
          </Button>
        )}
      </div>
    </div>
  )
}
