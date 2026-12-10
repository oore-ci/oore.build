// Kit: the file kind of Field. Loaded on screens that upload files.
import { FileInput, FileInputTrigger } from '@ui-sdk/solid/file-input'
import type { FileField } from './field'

export default function FileBox(props: { field: FileField }) {
  const picked = () => props.field.value.map((file) => file.name).join(', ')
  return (
    <FileInput
      class="hold"
      accept={props.field.accept}
      multiple={props.field.many}
      value={props.field.value}
      onValueChange={(files) => props.field.onChange(files)}
    >
      <FileInputTrigger class={['in w file', { mono: picked() !== '' }]}>
        {picked() || (props.field.many ? 'Choose files' : 'Choose a file')}
      </FileInputTrigger>
    </FileInput>
  )
}
