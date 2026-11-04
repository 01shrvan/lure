import { Suspense } from "react"
import { TrapView } from "@/components/trap"

const TRAPS = ["agent-instructions", "readme-comment", "readme-unicode-tags", "source-comment", "test-output"]

export function generateStaticParams() {
  return TRAPS.map((id) => ({ id }))
}

async function Trap({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <TrapView id={id} />
}

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={null}>
      <Trap params={params} />
    </Suspense>
  )
}
