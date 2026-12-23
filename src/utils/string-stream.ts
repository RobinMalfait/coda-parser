export class StringStream {
  private pos = 0
  private str: string

  constructor(str: string) {
    this.str = str
  }

  skip(n: number) {
    this.pos += n
    return this
  }

  take(n: number) {
    let taken = this.str.slice(this.pos, this.pos + n)
    this.pos += n
    return taken
  }
}
