// typst compile document.typ, with photo.jpg being libjpeg-turbo's testorig.jpg.
#set document(title: "Two pages", date: none)
#set page(width: 200pt, height: 200pt, margin: 20pt)
#set text(size: 20pt)
Größe one
#place(bottom + left, rect(width: 40pt, height: 40pt, fill: rgb("#ff0000")))
#pagebreak()
#link("https://low.land/")[Page two]
#image("photo.jpg", width: 100pt)
